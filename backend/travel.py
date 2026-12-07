from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import math
import os
from pathlib import Path
import threading
import time

from dotenv import load_dotenv
import httpx

from .constraints import HOTEL_ID, PlanningConstraints, TravelLeg
from .schemas import Place, Stop, TransitInfo, Trip

load_dotenv(Path(__file__).with_name('.env'))

DEFAULT_BUFFER_MINUTES = 10
WALK_TRANSIT_THRESHOLD_MINUTES = 20
TRANSIT_ID_PREFIX = 'transit:'

PLACES_URL = 'https://places.googleapis.com/v1/places:searchText'
MATRIX_URL = 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix'
ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes'

PLACES_FIELD_MASK = 'places.id,places.displayName,places.location,places.formattedAddress'
MATRIX_FIELD_MASK = 'originIndex,destinationIndex,duration,distanceMeters,condition'
TRANSIT_ROUTE_FIELD_MASK = 'routes.legs.steps.transitDetails'

HTTP_TIMEOUT = 12.0
VALID_BASE_MODES = ('WALK', 'DRIVE', 'BICYCLE')

_cache_lock = threading.Lock()
_place_cache: dict[tuple[str, str], Place | None] = {}
_transit_summary_cache: dict[tuple[float, float, float, float], str | None] = {}


def _api_key() -> str:
    return os.getenv('GOOGLE_MAPS_API_KEY', '').strip()


def configured() -> bool:
    return bool(_api_key())


def clear_caches() -> None:
    with _cache_lock:
        _place_cache.clear()
        _transit_summary_cache.clear()


def is_auto_transit(stop: Stop) -> bool:
    return stop.category == 'transit' and (stop.transit is not None or stop.id.startswith(TRANSIT_ID_PREFIX))


def _norm(value: str) -> str:
    return ' '.join(value.casefold().split())


def _has_coords(place: Place) -> bool:
    return place.lat is not None and place.lng is not None


def _parse_seconds(duration: str | None) -> int | None:
    if not duration or not duration.endswith('s'):
        return None
    try:
        return max(0, int(round(float(duration[:-1]))))
    except ValueError:
        return None


def _minutes_from_seconds(seconds: int) -> int:
    return 0 if seconds <= 0 else max(1, math.ceil(seconds / 60))


def _buffered(duration_minutes: int, buffer_minutes: int) -> int:
    return min(720, duration_minutes + buffer_minutes)


def transit_departure_time(lng: float | None = None) -> str:
    offset_hours = round((lng or 0.0) / 15.0)
    local_tz = timezone(timedelta(hours=offset_hours))
    now_local = datetime.now(local_tz)
    target = (now_local + timedelta(days=1)).replace(hour=11, minute=0, second=0, microsecond=0)
    while target.weekday() >= 5:  # Prefer weekday transit frequency
        target += timedelta(days=1)
    return target.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def resolve_place(name: str, near: str = '', address: str | None = None) -> Place | None:
    key = _api_key()
    if not key or not name.strip():
        return None
    cache_key = (_norm(name), _norm(near))
    with _cache_lock:
        if cache_key in _place_cache:
            return _place_cache[cache_key]

    query = name.strip()
    if near and _norm(near) not in _norm(query):
        query = f'{query}, {near.strip()}'
    elif address and _norm(address) not in _norm(query):
        query = f'{query}, {address.strip()}'

    result: Place | None = None
    try:
        with httpx.Client(timeout=HTTP_TIMEOUT) as client:
            resp = client.post(
                PLACES_URL,
                headers={
                    'Content-Type': 'application/json',
                    'X-Goog-Api-Key': key,
                    'X-Goog-FieldMask': PLACES_FIELD_MASK,
                },
                json={'textQuery': query, 'maxResultCount': 1},
            )
        if resp.is_success:
            places = resp.json().get('places') or []
            if places:
                p = places[0]
                loc = p.get('location') or {}
                if loc.get('latitude') is not None and loc.get('longitude') is not None:
                    display = (p.get('displayName') or {}).get('text') or name
                    result = Place(
                        name=display,
                        placeId=p.get('id'),
                        lat=float(loc['latitude']),
                        lng=float(loc['longitude']),
                        address=p.get('formattedAddress') or address,
                    )
        else:
            print(f'[travel] places search failed ({resp.status_code}) for "{query}"', flush=True)
    except Exception as exc:
        print(f'[travel] places lookup error for "{query}": {exc}', flush=True)

    if result is not None:
        with _cache_lock:
            _place_cache[cache_key] = result
    return result


def _waypoint(place: Place) -> dict:
    return {'waypoint': {'location': {'latLng': {'latitude': place.lat, 'longitude': place.lng}}}}


def _post_matrix(client: httpx.Client, key: str, origins: list[Place], destinations: list[Place],
                 mode: str, departure_time: str | None = None) -> list[dict] | None:
    body: dict = {
        'origins': [_waypoint(p) for p in origins],
        'destinations': [_waypoint(p) for p in destinations],
        'travelMode': mode,
    }
    if mode == 'TRANSIT' and departure_time:
        body['departureTime'] = departure_time
    resp = client.post(
        MATRIX_URL,
        headers={
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': key,
            'X-Goog-FieldMask': MATRIX_FIELD_MASK,
        },
        json=body,
    )
    if not resp.is_success and mode == 'TRANSIT' and departure_time and resp.status_code == 400:
        body.pop('departureTime', None)
        resp = client.post(
            MATRIX_URL,
            headers={
                'Content-Type': 'application/json',
                'X-Goog-Api-Key': key,
                'X-Goog-FieldMask': MATRIX_FIELD_MASK,
            },
            json=body,
        )
    if not resp.is_success:
        print(f'[travel] route matrix ({mode}) failed ({resp.status_code}): {resp.text[:240]}', flush=True)
        return None
    data = resp.json()
    return data if isinstance(data, list) else None


def compute_route_matrix(origins: list[Place], destinations: list[Place], mode: str,
                         departure_time: str | None = None) -> dict[tuple[int, int], tuple[int, int]]:
    key = _api_key()
    if not key or not origins or not destinations:
        return {}

    max_elements = 100 if mode == 'TRANSIT' else 625
    # Choose chunk sizes so len(o_chunk) * len(d_chunk) <= max_elements.
    d_step = min(len(destinations), max(1, int(math.isqrt(max_elements)) if len(origins) > 10 else max_elements))
    o_step = max(1, max_elements // d_step)
    results: dict[tuple[int, int], tuple[int, int]] = {}

    try:
        with httpx.Client(timeout=HTTP_TIMEOUT) as client:
            for o_start in range(0, len(origins), o_step):
                o_chunk = origins[o_start:o_start + o_step]
                for d_start in range(0, len(destinations), d_step):
                    d_chunk = destinations[d_start:d_start + d_step]
                    rows = _post_matrix(client, key, o_chunk, d_chunk, mode, departure_time)
                    if not rows:
                        continue
                    for row in rows:
                        if row.get('condition') not in (None, 'ROUTE_EXISTS'):
                            continue
                        secs = _parse_seconds(row.get('duration'))
                        if secs is None:
                            continue
                        oi = o_start + int(row.get('originIndex', 0))
                        di = d_start + int(row.get('destinationIndex', 0))
                        dist = int(row.get('distanceMeters') or 0)
                        results[(oi, di)] = (secs, dist)
    except Exception as exc:
        print(f'[travel] route matrix ({mode}) error: {exc}', flush=True)
    return results


def fetch_transit_summary(origin: Place, destination: Place) -> str | None:
    key = _api_key()
    if not key or not _has_coords(origin) or not _has_coords(destination):
        return None
    cache_key = (round(origin.lat, 5), round(origin.lng, 5), round(destination.lat, 5), round(destination.lng, 5))
    with _cache_lock:
        if cache_key in _transit_summary_cache:
            return _transit_summary_cache[cache_key]

    summary: str | None = None
    body: dict = {
        'origin': {'location': {'latLng': {'latitude': origin.lat, 'longitude': origin.lng}}},
        'destination': {'location': {'latLng': {'latitude': destination.lat, 'longitude': destination.lng}}},
        'travelMode': 'TRANSIT',
        'departureTime': transit_departure_time(origin.lng),
    }
    try:
        with httpx.Client(timeout=HTTP_TIMEOUT) as client:
            resp = client.post(
                ROUTES_URL,
                headers={
                    'Content-Type': 'application/json',
                    'X-Goog-Api-Key': key,
                    'X-Goog-FieldMask': TRANSIT_ROUTE_FIELD_MASK,
                },
                json=body,
            )
            if not resp.is_success and resp.status_code == 400:
                body.pop('departureTime', None)
                resp = client.post(
                    ROUTES_URL,
                    headers={
                        'Content-Type': 'application/json',
                        'X-Goog-Api-Key': key,
                        'X-Goog-FieldMask': TRANSIT_ROUTE_FIELD_MASK,
                    },
                    json=body,
                )
        if resp.is_success:
            routes = resp.json().get('routes') or []
            labels: list[str] = []
            for leg in (routes[0].get('legs') or []) if routes else []:
                for step in leg.get('steps') or []:
                    td = step.get('transitDetails') or {}
                    line = td.get('transitLine') or {}
                    vehicle = ((line.get('vehicle') or {}).get('name') or {}).get('text') or ''
                    line_name = line.get('nameShort') or line.get('name') or ''
                    label = ' '.join(part for part in (vehicle, line_name) if part).strip()
                    if label and (not labels or labels[-1] != label):
                        labels.append(label)
            if labels:
                summary = ' → '.join(labels[:4])
    except Exception as exc:
        print(f'[travel] transit summary error: {exc}', flush=True)

    with _cache_lock:
        _transit_summary_cache[cache_key] = summary
    return summary


def _base_mode(trip: Trip) -> str:
    mode = trip.details.get('travelMode')
    return mode if mode in VALID_BASE_MODES else 'WALK'


def _matrix_covers(problem: PlanningConstraints, mode: str) -> bool:
    if problem.travelMode != mode or not problem.travelLegs:
        return False
    ids = {a.id for a in problem.activities}
    if len(ids) <= 1:
        return True
    pairs = {(leg.fromId, leg.toId) for leg in problem.travelLegs}
    return all((a, b) in pairs for a in ids for b in ids if a != b)


def _copy_known_places(data: dict, trip: Trip) -> None:
    by_id = {s.id: s.place for s in trip.stops if not is_auto_transit(s) and _has_coords(s.place)}
    by_name = {_norm(s.place.name): s.place for s in trip.stops if not is_auto_transit(s) and _has_coords(s.place)}
    for activity in data['activities']:
        p = activity['place']
        if p.get('lat') is not None and p.get('lng') is not None:
            continue
        known = by_id.get(activity['id']) or by_name.get(_norm(p.get('name', '')))
        if known:
            activity['place'] = known.model_dump(exclude_none=True)


def hotel_place(trip: Trip) -> Place | None:
    hotel = trip.details.get('hotel')
    if not isinstance(hotel, dict) or not isinstance(hotel.get('place'), dict):
        return None
    try:
        return Place.model_validate(hotel['place'])
    except ValueError:
        return None


def travel_minutes(origins: list[Place], destinations: list[Place], mode: str,
                   threshold_min: int = WALK_TRANSIT_THRESHOLD_MINUTES) -> dict[tuple[int, int], tuple[int, str, int]]:
    base = compute_route_matrix(origins, destinations, mode)
    result = {key: (_minutes_from_seconds(secs), mode, meters) for key, (secs, meters) in base.items()}
    long_walks = [key for key, (mins, _, _) in result.items() if mode == 'WALK' and mins > threshold_min]
    if long_walks:
        wanted = set(long_walks)
        o_idx = sorted({o for o, _ in long_walks})
        d_idx = sorted({d for _, d in long_walks})
        dep = transit_departure_time(origins[o_idx[0]].lng)
        transit = compute_route_matrix([origins[o] for o in o_idx], [destinations[d] for d in d_idx], 'TRANSIT',
                                       departure_time=dep)
        for (oi, di), (secs, meters) in transit.items():
            key = (o_idx[oi], d_idx[di])
            mins = _minutes_from_seconds(secs)
            if key in wanted and mins <= result[key][0]:
                result[key] = (mins, 'TRANSIT', meters or result[key][2])
    return result


def _with_hotel(problem: PlanningConstraints, trip: Trip) -> tuple[PlanningConstraints, list[str]]:
    place = hotel_place(trip)
    if place is None:
        if problem.startsFromHotel or problem.hotelLegs:
            return problem.model_copy(update={'startsFromHotel': False, 'hotelLegs': []}), []
        return problem, []
    data = problem.model_dump(mode='json')
    data['startsFromHotel'] = True
    if not _has_coords(place) and configured():
        destination = str(trip.details.get('destination') or '').strip()
        place = resolve_place(place.name, destination, place.address) or place
    if not _has_coords(place) or not configured():
        return PlanningConstraints.model_validate(data), [
            f'Could not locate your hotel on Google Maps; using {problem.travelMinutes} min to get to and from it.']
    mode = _base_mode(trip)
    located = [(a['id'], Place.model_validate(a['place'])) for a in data['activities']]
    located = [(aid, p) for aid, p in located if _has_coords(p)]
    have = {(leg.fromId, leg.toId) for leg in problem.hotelLegs if leg.mode == mode or leg.mode == 'TRANSIT'}
    if located and all((HOTEL_ID, aid) in have and (aid, HOTEL_ID) in have for aid, _ in located):
        return PlanningConstraints.model_validate(data), []
    places = [p for _, p in located]
    outbound = travel_minutes([place], places, mode, problem.walkTransitThresholdMinutes)
    inbound = travel_minutes(places, [place], mode, problem.walkTransitThresholdMinutes)
    legs = []
    for idx, (aid, _) in enumerate(located):
        for (frm, to), entry in (((HOTEL_ID, aid), outbound.get((0, idx))), ((aid, HOTEL_ID), inbound.get((idx, 0)))):
            if entry is None:
                continue
            mins, leg_mode, meters = entry
            legs.append(TravelLeg(fromId=frm, toId=to, mode=leg_mode, durationMinutes=mins,
                                  bufferedMinutes=_buffered(mins, problem.travelBufferMinutes),
                                  distanceMeters=meters).model_dump(exclude_none=True))
    data['hotelLegs'] = legs
    return PlanningConstraints.model_validate(data), []


def enrich_travel(problem: PlanningConstraints, trip: Trip) -> tuple[PlanningConstraints, list[str]]:
    problem, warnings = _enrich_pairs(problem, trip)
    problem, hotel_warnings = _with_hotel(problem, trip)
    return problem, [*warnings, *hotel_warnings]


def _enrich_pairs(problem: PlanningConstraints, trip: Trip) -> tuple[PlanningConstraints, list[str]]:
    mode = _base_mode(trip)
    if _matrix_covers(problem, mode):
        return problem, []
    if not configured():
        return problem, []

    started = time.perf_counter()
    data = problem.model_dump(mode='json')
    _copy_known_places(data, trip)

    destination = str(trip.details.get('destination') or '').strip()
    missing_indices = [
        idx for idx, a in enumerate(data['activities'])
        if a['place'].get('lat') is None or a['place'].get('lng') is None
    ]
    if missing_indices:
        def _lookup(idx: int) -> tuple[int, Place | None]:
            place = data['activities'][idx]['place']
            return idx, resolve_place(place.get('name', ''), destination, place.get('address'))

        with ThreadPoolExecutor(max_workers=min(6, len(missing_indices))) as pool:
            for idx, resolved in pool.map(_lookup, missing_indices):
                if resolved is not None:
                    data['activities'][idx]['place'] = resolved.model_dump(exclude_none=True)

    located: list[tuple[int, str, Place]] = []
    unresolved_titles: list[str] = []
    for idx, a in enumerate(data['activities']):
        place = Place.model_validate(a['place'])
        if _has_coords(place):
            located.append((idx, a['id'], place))
        else:
            unresolved_titles.append(a['title'])

    warnings: list[str] = []
    if unresolved_titles:
        names = ', '.join(unresolved_titles[:4])
        warnings.append(
            f'Could not locate {names} on Google Maps; using {problem.travelMinutes} min fallback travel time for those legs.'
        )

    legs: list[dict] = []
    if len(located) >= 2:
        places = [p for _, _, p in located]
        base_matrix = compute_route_matrix(places, places, mode)
        buffer_min = problem.travelBufferMinutes
        threshold_min = problem.walkTransitThresholdMinutes

        long_walk_pairs: list[tuple[int, int, int, int]] = []
        base_results: dict[tuple[int, int], tuple[int, int]] = {}
        for i in range(len(located)):
            for j in range(len(located)):
                if i == j:
                    continue
                entry = base_matrix.get((i, j))
                if entry is None:
                    continue
                dur_min = _minutes_from_seconds(entry[0])
                dist_m = entry[1]
                base_results[(i, j)] = (dur_min, dist_m)
                if mode == 'WALK' and dur_min > threshold_min:
                    long_walk_pairs.append((i, j, dur_min, dist_m))

        transit_matrix: dict[tuple[int, int], tuple[int, int]] = {}
        if long_walk_pairs:
            t_orig_indices = sorted({i for i, _, _, _ in long_walk_pairs})
            t_dest_indices = sorted({j for _, j, _, _ in long_walk_pairs})
            t_orig_places = [places[i] for i in t_orig_indices]
            t_dest_places = [places[j] for j in t_dest_indices]
            dep = transit_departure_time(t_orig_places[0].lng)
            raw_transit = compute_route_matrix(t_orig_places, t_dest_places, 'TRANSIT', departure_time=dep)
            for (oi, di), val in raw_transit.items():
                transit_matrix[(t_orig_indices[oi], t_dest_indices[di])] = val

        for (i, j), (base_min, base_dist) in base_results.items():
            from_id = located[i][1]
            to_id = located[j][1]
            if mode == 'WALK' and base_min > threshold_min:
                t_entry = transit_matrix.get((i, j))
                if t_entry is not None:
                    t_min = _minutes_from_seconds(t_entry[0])
                    if t_min <= base_min:
                        legs.append(TravelLeg(
                            fromId=from_id,
                            toId=to_id,
                            mode='TRANSIT',
                            durationMinutes=t_min,
                            bufferedMinutes=_buffered(t_min, buffer_min),
                            distanceMeters=t_entry[1] or base_dist,
                            walkMinutes=base_min,
                        ).model_dump(exclude_none=True))
                        continue
                legs.append(TravelLeg(
                    fromId=from_id,
                    toId=to_id,
                    mode='WALK',
                    durationMinutes=base_min,
                    bufferedMinutes=_buffered(base_min, buffer_min),
                    distanceMeters=base_dist,
                    walkMinutes=base_min,
                ).model_dump(exclude_none=True))
            else:
                legs.append(TravelLeg(
                    fromId=from_id,
                    toId=to_id,
                    mode=mode,
                    durationMinutes=base_min,
                    bufferedMinutes=_buffered(base_min, buffer_min),
                    distanceMeters=base_dist,
                ).model_dump(exclude_none=True))

        if not legs:
            warnings.append(
                f'Could not fetch live travel times from Google Routes API; using {problem.travelMinutes} min fallback travel time.'
            )

    data['travelMode'] = mode
    data['travelLegs'] = legs
    updated = PlanningConstraints.model_validate(data)
    print(
        f'[timing] travel mode={mode} places={len(located)}/{len(data["activities"])} '
        f'legs={len(legs)} {time.perf_counter() - started:.2f}s',
        flush=True,
    )
    return updated, warnings


def build_transit_stops(stops: list[Stop], problem: PlanningConstraints) -> tuple[list[Stop], list[str]]:
    if not problem.travelLegs:
        return stops, []

    leg_map = {(leg.fromId, leg.toId): leg for leg in problem.travelLegs}
    activity_stops = [s for s in stops if not is_auto_transit(s)]
    by_day: dict[int, list[Stop]] = {}
    for stop in activity_stops:
        by_day.setdefault(stop.day, []).append(stop)

    transit_stops: list[Stop] = []
    warnings: list[str] = []

    for day_num in sorted(by_day):
        ordered = sorted(by_day[day_num], key=lambda s: (s.start, s.id))
        for prev, nxt in zip(ordered, ordered[1:]):
            leg = leg_map.get((prev.id, nxt.id))
            if leg is None:
                continue
            if leg.mode == 'WALK' and leg.durationMinutes > problem.walkTransitThresholdMinutes:
                warnings.append(
                    f'Long walk from "{prev.title}" to "{nxt.title}" (~{leg.durationMinutes} min); '
                    'no faster public transit route was found.'
                )
                continue
            if leg.mode != 'TRANSIT':
                continue

            prev_end = datetime.fromisoformat(prev.end)
            nxt_start = datetime.fromisoformat(nxt.start)
            gap_min = int((nxt_start - prev_end).total_seconds() // 60)
            if gap_min <= 0:
                continue

            dur_min = max(1, leg.durationMinutes)
            buf_min = max(0, leg.bufferedMinutes - leg.durationMinutes)
            t_start = max(prev_end, nxt_start - timedelta(minutes=dur_min + buf_min))
            t_end = min(nxt_start, t_start + timedelta(minutes=dur_min))
            if t_end <= t_start:
                continue

            summary = leg.transitSummary
            note_parts = [f'Public transit (~{leg.durationMinutes} min + {buf_min} min buffer']
            if leg.walkMinutes is not None:
                note_parts[0] += f'; walking takes ~{leg.walkMinutes} min'
            note_parts[0] += ').'
            if summary:
                note_parts.append(f'Suggested route: {summary}.')
            note_parts.append('Check live transit schedules before departing.')

            transit_stops.append(Stop(
                id=f'{TRANSIT_ID_PREFIX}{prev.id}->{nxt.id}',
                day=day_num,
                title=f'Transit to {nxt.title}',
                start=t_start.isoformat(),
                end=t_end.isoformat(),
                place=Place(name=f'{prev.place.name} → {nxt.place.name}'),
                category='transit',
                locked=False,
                notes=' '.join(note_parts),
                transit=TransitInfo(
                    fromStopId=prev.id,
                    toStopId=nxt.id,
                    mode='TRANSIT',
                    durationMinutes=leg.durationMinutes,
                    bufferMinutes=buf_min,
                    distanceMeters=leg.distanceMeters,
                    walkMinutes=leg.walkMinutes,
                    summary=summary,
                ),
            ))

    combined = [*activity_stops, *transit_stops]
    combined.sort(key=lambda s: (s.start, 0 if s.category == 'transit' else 1, s.id))
    return combined, warnings


def attach_transit_summaries(stops: list[Stop]) -> list[Stop]:
    if not configured():
        return stops
    by_id = {s.id: s for s in stops if not is_auto_transit(s)}
    targets = [
        (idx, s) for idx, s in enumerate(stops)
        if is_auto_transit(s) and s.transit and not s.transit.summary
        and s.transit.fromStopId in by_id and s.transit.toStopId in by_id
        and _has_coords(by_id[s.transit.fromStopId].place)
        and _has_coords(by_id[s.transit.toStopId].place)
    ]
    if not targets:
        return stops

    def _lookup(item: tuple[int, Stop]) -> tuple[int, str | None]:
        idx, stop = item
        origin = by_id[stop.transit.fromStopId].place
        dest = by_id[stop.transit.toStopId].place
        return idx, fetch_transit_summary(origin, dest)

    updated = list(stops)
    with ThreadPoolExecutor(max_workers=min(4, len(targets))) as pool:
        for idx, summary in pool.map(_lookup, targets):
            if not summary:
                continue
            stop = updated[idx]
            new_transit = stop.transit.model_copy(update={'summary': summary})
            base_notes = stop.notes or ''
            suffix = 'Check live transit schedules before departing.'
            if suffix in base_notes:
                notes = base_notes.replace(suffix, f'Suggested route: {summary}. {suffix}')
            else:
                notes = f'{base_notes} Suggested route: {summary}.'.strip()
            updated[idx] = stop.model_copy(update={'transit': new_transit, 'notes': notes})
    return updated
