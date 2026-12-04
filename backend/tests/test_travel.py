"""Unit tests for pairwise real travel times, +10 min buffer, and >20 min walk -> public transit stops."""
from datetime import datetime

from fastapi.testclient import TestClient
import pytest

from backend import planner, travel
from backend.constraints import Extraction, PlanningConstraints, TravelLeg
from backend.main import app
from backend.schemas import Place, Trip
from backend.solver import prepare_constraints, solve


@pytest.fixture(autouse=True)
def reset_travel_caches(monkeypatch):
    monkeypatch.delenv('GOOGLE_MAPS_API_KEY', raising=False)
    travel.clear_caches()
    yield
    travel.clear_caches()


def _make_trip(days: int = 1, travel_mode: str = 'WALK') -> Trip:
    end = '2026-11-20' if days == 1 else f'2026-11-{19 + days:02d}'
    return Trip(
        id='travel-trip',
        name='Paris Trip',
        ownerId='user',
        memberIds=['user'],
        startDate='2026-11-20',
        endDate=end,
        details={'destination': 'Paris', 'travelMode': travel_mode},
        anchors=['A'],
    )


def _act(sid: str, *, anchor: bool = False, required: bool = False, duration: int = 60,
         lat: float | None = None, lng: float | None = None, dates: list[str] | None = None):
    place = {'name': sid}
    if lat is not None and lng is not None:
        place.update(lat=lat, lng=lng, placeId=f'pid-{sid}')
    return {
        'id': sid,
        'title': sid,
        'place': place,
        'durationMinutes': duration,
        'windows': [{'date': d, 'start': '09:00', 'end': '18:00'} for d in (dates or ['2026-11-20'])],
        'required': required,
        'anchorIndices': [0] if anchor else [],
        'costCents': 1000,
        'preferenceScore': 50,
    }


def test_enrich_travel_switches_long_walks_to_transit_with_10_min_buffer(monkeypatch):
    monkeypatch.setenv('GOOGLE_MAPS_API_KEY', 'test-server-key')
    trip = _make_trip()

    coords = {
        'A': Place(name='Eiffel Tower', placeId='p-a', lat=48.8584, lng=2.2945),
        'B': Place(name='Champ de Mars', placeId='p-b', lat=48.8556, lng=2.2986),
        'C': Place(name='Louvre Museum', placeId='p-c', lat=48.8606, lng=2.3376),
    }
    monkeypatch.setattr(travel, 'resolve_place', lambda name, near='', address=None: coords.get(name))

    def fake_matrix(origins, destinations, mode, departure_time=None):
        by_pid = {p.placeId: i for i, p in enumerate(origins)}
        d_by_pid = {p.placeId: j for j, p in enumerate(destinations)}
        out = {}
        if mode == 'WALK':
            # A <-> B: 8 min walk (<= 20 min -> keep WALK, buffered = 18 min)
            # A <-> C: 45 min walk (> 20 min -> check TRANSIT)
            # B <-> C: 20 min walk (== 20 min -> keep WALK, NOT > 20 min, buffered = 30 min)
            walk_sec = {
                ('p-a', 'p-b'): (480, 600), ('p-b', 'p-a'): (480, 600),
                ('p-a', 'p-c'): (2700, 3600), ('p-c', 'p-a'): (2700, 3600),
                ('p-b', 'p-c'): (1200, 1600), ('p-c', 'p-b'): (1200, 1600),
            }
            for (fa, fb), val in walk_sec.items():
                if fa in by_pid and fb in d_by_pid:
                    out[(by_pid[fa], d_by_pid[fb])] = val
        elif mode == 'TRANSIT':
            # A <-> C: 22 min by public transit (buffered = 32 min)
            transit_sec = {
                ('p-a', 'p-c'): (1320, 4100), ('p-c', 'p-a'): (1320, 4100),
            }
            for (fa, fb), val in transit_sec.items():
                if fa in by_pid and fb in d_by_pid:
                    out[(by_pid[fa], d_by_pid[fb])] = val
        return out

    monkeypatch.setattr(travel, 'compute_route_matrix', fake_matrix)

    raw = PlanningConstraints.model_validate({
        'activities': [_act('A', anchor=True), _act('B', required=True), _act('C', required=True)],
        'maxActivitiesPerDay': 3,
    })
    enriched, warnings = travel.enrich_travel(raw, trip)
    assert not warnings
    legs = {(l.fromId, l.toId): l for l in enriched.travelLegs}

    assert legs[('A', 'B')].mode == 'WALK'
    assert legs[('A', 'B')].durationMinutes == 8
    assert legs[('A', 'B')].bufferedMinutes == 18

    assert legs[('B', 'C')].mode == 'WALK'
    assert legs[('B', 'C')].durationMinutes == 20
    assert legs[('B', 'C')].bufferedMinutes == 30

    assert legs[('A', 'C')].mode == 'TRANSIT'
    assert legs[('A', 'C')].durationMinutes == 22
    assert legs[('A', 'C')].bufferedMinutes == 32
    assert legs[('A', 'C')].walkMinutes == 45


def test_solver_respects_pairwise_times_and_inserts_transit_stop():
    trip = _make_trip()
    problem = PlanningConstraints.model_validate({
        'activities': [
            _act('A', anchor=True, lat=48.8584, lng=2.2945),
            _act('B', required=True, lat=48.8556, lng=2.2986),
            _act('C', required=True, lat=48.8606, lng=2.3376),
        ],
        'before': [
            {'beforeId': 'A', 'afterId': 'B', 'gapMinutes': 0},
            {'beforeId': 'B', 'afterId': 'C', 'gapMinutes': 0},
        ],
        'maxActivitiesPerDay': 3,
        'travelLegs': [
            # A -> B: 8 min walk + 10 min buffer = 18 min (tighter than old 30 min!)
            {'fromId': 'A', 'toId': 'B', 'mode': 'WALK', 'durationMinutes': 8, 'bufferedMinutes': 18},
            {'fromId': 'B', 'toId': 'A', 'mode': 'WALK', 'durationMinutes': 8, 'bufferedMinutes': 18},
            # B -> C: 45 min walk -> 22 min transit + 10 min buffer = 32 min!
            {'fromId': 'B', 'toId': 'C', 'mode': 'TRANSIT', 'durationMinutes': 22, 'bufferedMinutes': 32,
             'walkMinutes': 45, 'transitSummary': 'Metro Line 1'},
            {'fromId': 'C', 'toId': 'B', 'mode': 'TRANSIT', 'durationMinutes': 22, 'bufferedMinutes': 32,
             'walkMinutes': 45},
            {'fromId': 'A', 'toId': 'C', 'mode': 'TRANSIT', 'durationMinutes': 25, 'bufferedMinutes': 35,
             'walkMinutes': 50},
            {'fromId': 'C', 'toId': 'A', 'mode': 'TRANSIT', 'durationMinutes': 25, 'bufferedMinutes': 35,
             'walkMinutes': 50},
        ],
    })

    stops, warnings = solve(trip, prepare_constraints(problem, trip))
    activities = [s for s in stops if s.category != 'transit']
    transits = [s for s in stops if s.category == 'transit']

    assert [s.id for s in activities] == ['A', 'B', 'C']
    gap_ab = int((datetime.fromisoformat(activities[1].start) - datetime.fromisoformat(activities[0].end)).total_seconds() // 60)
    gap_bc = int((datetime.fromisoformat(activities[2].start) - datetime.fromisoformat(activities[1].end)).total_seconds() // 60)

    # Real travel times + 10 min buffer respected (and on a relaxed day, stops spread comfortably with >= required gap)
    assert gap_ab >= 18
    assert gap_bc >= 32
    # Stops are spread across the 09:00–18:00 day instead of all front-loaded at 09:00
    assert activities[0].start[11:16] > '09:00'
    assert activities[-1].end[11:16] > '13:30'
    # Cleanly rounded start times (multiple of 5 or 15 min)
    assert all(int(s.start[14:16]) % 5 == 0 for s in activities)

    # Exactly one auto-scheduled transit block inserted for B -> C (not A -> B)
    assert len(transits) == 1
    tr = transits[0]
    assert tr.id == 'transit:B->C'
    assert tr.category == 'transit'
    assert tr.locked is False
    assert tr.place.lat is None and tr.place.lng is None
    assert tr.transit is not None
    assert tr.transit.fromStopId == 'B'
    assert tr.transit.toStopId == 'C'
    assert tr.transit.durationMinutes == 22
    assert tr.transit.bufferMinutes == 10
    assert tr.transit.walkMinutes == 45
    assert tr.transit.summary == 'Metro Line 1'
    # Transit block is 22 min long, leaving 10 min buffer right before C starts
    tr_dur = int((datetime.fromisoformat(tr.end) - datetime.fromisoformat(tr.start)).total_seconds() // 60)
    buf_after = int((datetime.fromisoformat(activities[2].start) - datetime.fromisoformat(tr.end)).total_seconds() // 60)
    assert tr_dur == 22
    assert buf_after == 10
    assert not any('no faster public transit' in w for w in warnings)


def test_tight_window_uses_exact_short_walk_gap_below_30_min():
    trip = _make_trip()
    # Active hours 09:00–11:18 can ONLY fit two 60-min stops if travel gap is 18 min (would be UNSAT with old 30 min!)
    problem = PlanningConstraints.model_validate({
        'activeHours': {'start': '09:00', 'end': '11:18'},
        'activities': [_act('A', anchor=True), _act('B', required=True)],
        'before': [{'beforeId': 'A', 'afterId': 'B', 'gapMinutes': 0}],
        'maxActivitiesPerDay': 2,
        'travelLegs': [
            {'fromId': 'A', 'toId': 'B', 'mode': 'WALK', 'durationMinutes': 8, 'bufferedMinutes': 18},
            {'fromId': 'B', 'toId': 'A', 'mode': 'WALK', 'durationMinutes': 8, 'bufferedMinutes': 18},
        ],
    })
    stops, _ = solve(trip, prepare_constraints(problem, trip))
    assert len(stops) == 2
    gap = int((datetime.fromisoformat(stops[1].start) - datetime.fromisoformat(stops[0].end)).total_seconds() // 60)
    assert gap == 18


def test_relax_extracted_durations_enforces_2h_minimum_when_windows_fit():
    trip = _make_trip()
    raw = PlanningConstraints.model_validate({
        'activities': [
            {**_act('walk', anchor=True, duration=60), 'category': 'sight'},
            {**_act('cafe', required=False, duration=45), 'category': 'food'},
            {**_act('short_show', required=False, duration=60), 'category': 'activity',
             'windows': [{'date': '2026-11-20', 'start': '19:00', 'end': '20:00'}]},
        ],
    })
    ext = Extraction(status='ready', reply='ok', destination='Paris', constraints=raw)
    relaxed = planner._relax_extracted_durations(ext, trip)
    by_id = {a.id: a for a in relaxed.constraints.activities}
    assert by_id['walk'].durationMinutes == 120
    assert by_id['cafe'].durationMinutes == 90
    assert by_id['short_show'].durationMinutes == 60  # window is only 60 min, untouched


def test_solver_clusters_nearby_stops_to_minimize_daily_span():
    trip = _make_trip()
    # A and B are 5 min apart; C is 40 min from both.
    # Optimal order puts A and B adjacent (5 + 40 = 45 min travel, not A -> C -> B = 80 min).
    problem = PlanningConstraints.model_validate({
        'activities': [_act('A', anchor=True), _act('C', required=True), _act('B', required=True)],
        'maxActivitiesPerDay': 3,
        'travelLegs': [
            {'fromId': 'A', 'toId': 'B', 'mode': 'WALK', 'durationMinutes': 5, 'bufferedMinutes': 15},
            {'fromId': 'B', 'toId': 'A', 'mode': 'WALK', 'durationMinutes': 5, 'bufferedMinutes': 15},
            {'fromId': 'A', 'toId': 'C', 'mode': 'TRANSIT', 'durationMinutes': 30, 'bufferedMinutes': 40, 'walkMinutes': 60},
            {'fromId': 'C', 'toId': 'A', 'mode': 'TRANSIT', 'durationMinutes': 30, 'bufferedMinutes': 40, 'walkMinutes': 60},
            {'fromId': 'B', 'toId': 'C', 'mode': 'TRANSIT', 'durationMinutes': 30, 'bufferedMinutes': 40, 'walkMinutes': 60},
            {'fromId': 'C', 'toId': 'B', 'mode': 'TRANSIT', 'durationMinutes': 30, 'bufferedMinutes': 40, 'walkMinutes': 60},
        ],
    })
    stops, _ = solve(trip, prepare_constraints(problem, trip))
    order = [s.id for s in stops if s.category != 'transit']
    # C must NOT be sandwiched between A and B.
    assert order[1] != 'C'


def test_long_walk_without_transit_warns_user():
    trip = _make_trip()
    problem = PlanningConstraints.model_validate({
        'activities': [_act('A', anchor=True), _act('B', required=True)],
        'before': [{'beforeId': 'A', 'afterId': 'B', 'gapMinutes': 0}],
        'maxActivitiesPerDay': 2,
        'travelLegs': [
            {'fromId': 'A', 'toId': 'B', 'mode': 'WALK', 'durationMinutes': 35, 'bufferedMinutes': 45, 'walkMinutes': 35},
            {'fromId': 'B', 'toId': 'A', 'mode': 'WALK', 'durationMinutes': 35, 'bufferedMinutes': 45, 'walkMinutes': 35},
        ],
    })
    stops, warnings = solve(trip, prepare_constraints(problem, trip))
    assert not any(s.category == 'transit' for s in stops)
    assert any('Long walk' in w and '35 min' in w for w in warnings)


def test_calendar_edit_regenerates_transit_stops_and_rejects_moving_transit():
    client = TestClient(app)
    trip = _make_trip()
    problem = PlanningConstraints.model_validate({
        'activities': [
            _act('A', anchor=True, lat=48.8584, lng=2.2945),
            _act('B', required=True, lat=48.8606, lng=2.3376),
        ],
        'maxActivitiesPerDay': 2,
        'travelLegs': [
            {'fromId': 'A', 'toId': 'B', 'mode': 'TRANSIT', 'durationMinutes': 22, 'bufferedMinutes': 32, 'walkMinutes': 45},
            {'fromId': 'B', 'toId': 'A', 'mode': 'TRANSIT', 'durationMinutes': 22, 'bufferedMinutes': 32, 'walkMinutes': 45},
        ],
    })
    stops, _ = solve(trip, problem)
    assert any(s.id == 'transit:A->B' for s in stops)
    trip.stops = stops
    trip.details['plannerConstraints'] = problem.model_dump(mode='json')

    # Moving the auto-transit stop itself must be rejected cleanly with 422.
    tr = next(s for s in trip.stops if s.category == 'transit')
    bad_resp = client.post('/api/itinerary/change', json={
        'trip': trip.model_dump(mode='json'),
        'diff': [{'stopId': tr.id, 'from': {'start': tr.start, 'end': tr.end}, 'to': {'start': tr.start, 'end': tr.end}}],
    })
    assert bad_resp.status_code == 422
    assert 'automatically' in bad_resp.json()['detail']

    # Moving activity B later succeeds and regenerates the transit stop right before B's new time!
    b_stop = next(s for s in trip.stops if s.id == 'B')
    orig = {'start': b_stop.start, 'end': b_stop.end}
    b_stop.start = '2026-11-20T15:00:00'
    b_stop.end = '2026-11-20T16:00:00'
    ok_resp = client.post('/api/itinerary/change', json={
        'trip': trip.model_dump(mode='json'),
        'diff': [{'stopId': 'B', 'from': orig, 'to': {'start': b_stop.start, 'end': b_stop.end}}],
    })
    assert ok_resp.status_code == 200, ok_resp.text
    changed = {s['id']: s for s in ok_resp.json()['changes']}
    assert 'transit:A->B' in changed
    # Positioned 22 min + 10 min buffer before 15:00 -> 14:28 to 14:50
    assert changed['transit:A->B']['start'] == '2026-11-20T14:28:00'
    assert changed['transit:A->B']['end'] == '2026-11-20T14:50:00'


def test_chat_proposal_and_accept_attaches_transit_summary(monkeypatch):
    client = TestClient(app)
    monkeypatch.setenv('GOOGLE_MAPS_API_KEY', 'test-server-key')
    trip = _make_trip()

    coords = {
        'A': Place(name='Eiffel Tower', placeId='p-a', lat=48.8584, lng=2.2945),
        'B': Place(name='Louvre Museum', placeId='p-b', lat=48.8606, lng=2.3376),
    }
    monkeypatch.setattr(travel, 'resolve_place', lambda name, near='', address=None: coords.get(name))

    matrix_calls = {'WALK': 0, 'TRANSIT': 0}

    def fake_matrix(origins, destinations, mode, departure_time=None):
        matrix_calls[mode] += 1
        if mode == 'WALK':
            return {(0, 1): (2700, 3600), (1, 0): (2700, 3600)}
        return {(0, 1): (1200, 4000), (1, 0): (1200, 4000)}

    monkeypatch.setattr(travel, 'compute_route_matrix', fake_matrix)
    monkeypatch.setattr(travel, 'fetch_transit_summary', lambda o, d: 'RER C → Metro 1')

    raw = PlanningConstraints.model_validate({
        'activities': [_act('A', anchor=True), _act('B', required=False)],
        'maxActivitiesPerDay': 2,
    })
    monkeypatch.setattr(planner, 'extract', lambda _: Extraction(status='ready', reply='Pick extras.', destination='Paris', constraints=raw))

    first = client.post('/api/chat', json={
        'message': 'Plan Paris', 'trip': trip.model_dump(mode='json'), 'groupPreferences': None, 'recentMessages': [],
    })
    assert first.status_code == 200, first.text
    proposal = first.json()
    assert proposal['status'] == 'gathering'
    assert matrix_calls == {'WALK': 1, 'TRANSIT': 1}

    trip.details.update(proposal['extracted'])
    monkeypatch.setattr(planner, 'extract', lambda _: pytest.fail('Must not re-run LLM'))
    second = client.post('/api/chat', json={
        'message': 'Include B', 'trip': trip.model_dump(mode='json'), 'groupPreferences': None, 'recentMessages': [],
        'suggestionDecision': {'proposalId': proposal['proposalId'], 'action': 'accept', 'acceptedIds': ['B']},
    })
    assert second.status_code == 200, second.text
    # Matrix was reused from proposal without re-querying Google Routes!
    assert matrix_calls == {'WALK': 1, 'TRANSIT': 1}
    itinerary = second.json()['itinerary']
    transit_stops = [s for s in itinerary if s['category'] == 'transit']
    assert len(transit_stops) == 1
    assert transit_stops[0]['transit']['summary'] == 'RER C → Metro 1'
    assert 'RER C → Metro 1' in transit_stops[0]['notes']
