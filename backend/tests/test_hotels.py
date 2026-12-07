from fastapi.testclient import TestClient
import pytest

from backend import hotels, llm, planner, travel
from backend.constraints import HOTEL_ID, Extraction, HotelExtraction, PlanningConstraints, TravelLeg
from backend.main import app
from backend.schemas import HotelRequest, Place, Trip
from backend.solver import solve


@pytest.fixture(autouse=True)
def disable_live_maps(monkeypatch):
    monkeypatch.delenv('GOOGLE_MAPS_API_KEY', raising=False)


@pytest.fixture
def client():
    return TestClient(app)


def make_trip(**details):
    return Trip(id='trip', name='Paris', ownerId='u', memberIds=['u'], startDate='2026-11-20', endDate='2026-11-21',
                details={'destination': 'Paris', **details}, anchors=['Louvre', 'Orsay'])


def options(*rows):
    return HotelExtraction.model_validate({'reply': 'Pick a place to stay.', 'hotels': [
        {'name': name, 'address': f'{i} Rue Test', 'area': 'Centre', 'nightlyCostCents': cost, 'notes': 'Central.'}
        for i, (name, cost) in enumerate(rows)]})


def fake_maps(monkeypatch, minutes_by_hotel):
    monkeypatch.setattr(travel, 'configured', lambda: True)
    monkeypatch.setattr(travel, 'resolve_place',
                        lambda name, near='', address=None: Place(name=name, lat=48.8, lng=2.3, address=address))

    def fake_minutes(origins, destinations, mode, threshold_min=20):
        return {(o, d): (minutes_by_hotel[origins[o].name][d], 'TRANSIT' if mode == 'WALK' else mode, 1000)
                for o in range(len(origins)) for d in range(len(destinations))}
    monkeypatch.setattr(travel, 'travel_minutes', fake_minutes)


def test_hotels_within_budget_and_travel_limit_are_ranked_by_fit(monkeypatch):
    fake_maps(monkeypatch, {'Near': [10, 15], 'Cheap': [20, 25], 'Far': [50, 70], 'Pricey': [5, 5], 'Ok': [25, 30]})
    cards = hotels.rank(options(('Near', 15000), ('Cheap', 9000), ('Far', 8000), ('Pricey', 40000), ('Ok', 14000)).hotels,
                        make_trip(), HotelRequest(budgetPerNight=200, maxTravelMinutes=40))
    assert [c.name for c in cards] == ['Cheap', 'Near', 'Ok']
    assert all(not c.overBudget and not c.overTravel for c in cards)
    assert cards[0].longestTravelMinutes == 25
    assert [(t.anchor, t.minutes, t.mode) for t in cards[0].travel] == [('Louvre', 20, 'TRANSIT'), ('Orsay', 25, 'TRANSIT')]
    assert cards[0].place.lat is not None


def test_too_few_matches_fall_back_to_the_closest_labeled_options(monkeypatch):
    fake_maps(monkeypatch, {'Good': [10, 10], 'Slightly far': [45, 45], 'Very far': [90, 90], 'Pricey': [5, 5]})
    cards = hotels.rank(options(('Good', 10000), ('Slightly far', 10000), ('Very far', 10000), ('Pricey', 90000)).hotels,
                        make_trip(), HotelRequest(budgetPerNight=200, maxTravelMinutes=40))
    assert [c.name for c in cards] == ['Good', 'Slightly far', 'Very far']
    assert cards[1].overTravel and not cards[1].overBudget
    assert len(cards) == 3


def test_without_maps_hotels_are_ranked_by_price_and_not_filtered_on_travel():
    cards = hotels.rank(options(('A', 30000), ('B', 12000), ('C', 18000)).hotels, make_trip(),
                        HotelRequest(budgetPerNight=None, maxTravelMinutes=30))
    assert [c.name for c in cards] == ['B', 'C', 'A']
    assert all(c.longestTravelMinutes is None and not c.overTravel for c in cards)


def test_hotel_request_returns_single_choice_cards(client, monkeypatch):
    calls = []

    def fake_ask(prompt, schema, **kwargs):
        calls.append((prompt, schema, kwargs))
        return options(('A', 12000), ('B', 15000), ('C', 18000))
    monkeypatch.setattr(llm, 'ask_json', fake_ask)
    monkeypatch.setattr(planner, 'extract', lambda _: pytest.fail('Hotels come before places'))
    body = {'message': 'Find hotels', 'trip': make_trip().model_dump(mode='json', exclude_none=True),
            'hotelRequest': {'budgetPerNight': 180, 'maxTravelMinutes': 30, 'style': 'boutique'}}
    response = client.post('/api/chat', json=body)
    assert response.status_code == 200, response.text
    data = response.json()
    assert [h['name'] for h in data['hotels']] == ['A', 'B', 'C']
    assert data['extracted']['pendingHotelProposal']['id'] == data['hotelProposalId']
    assert data['extracted']['hotelPreferences']['maxTravelMinutes'] == 30
    assert calls[0][1] is HotelExtraction and calls[0][2] == {'web': True}
    assert '"maxTravelMinutes": 30' in calls[0][0] and 'Louvre' in calls[0][0]


def test_picking_a_hotel_saves_it_and_continues_to_place_cards(client, monkeypatch):
    monkeypatch.setattr(llm, 'ask_json', lambda *_, **__: options(('A', 12000), ('B', 15000), ('C', 18000)))
    trip = make_trip()
    offered = client.post('/api/chat', json={'message': 'Find hotels', 'trip': trip.model_dump(mode='json', exclude_none=True),
                                             'hotelRequest': {}}).json()
    trip.details.update(offered['extracted'])
    window = [{'date': d, 'start': '09:00', 'end': '18:00'} for d in ('2026-11-20', '2026-11-21')]
    problem = PlanningConstraints.model_validate({'activities': [
        {'id': 'louvre', 'title': 'Louvre', 'place': {'name': 'Louvre'}, 'durationMinutes': 120, 'windows': window,
         'anchorIndices': [0]},
        {'id': 'orsay', 'title': 'Orsay', 'place': {'name': 'Orsay'}, 'durationMinutes': 120, 'windows': window,
         'anchorIndices': [1]},
        {'id': 'park', 'title': 'Park', 'place': {'name': 'Park'}, 'durationMinutes': 60, 'windows': window}]})
    seen = []
    monkeypatch.setattr(planner, 'extract', lambda req: seen.append(req.trip.details.get('hotel')) or Extraction(
        status='ready', reply='Pick places.', constraints=problem))
    stale = {'message': 'x', 'trip': trip.model_dump(mode='json', exclude_none=True),
             'hotelDecision': {'proposalId': 'old', 'hotelId': 'hotel-1'}}
    assert client.post('/api/chat', json=stale).status_code == 422
    body = {**stale, 'hotelDecision': {'proposalId': offered['hotelProposalId'], 'hotelId': 'hotel-2'}}
    data = client.post('/api/chat', json=body).json()
    assert seen[0]['name'] == 'B'
    assert data['extracted']['hotel']['name'] == 'B'
    assert data['extracted']['pendingHotelProposal'] is None
    assert [s['id'] for s in data['suggestions']] == ['park']
    trip.details.update(data['extracted'])
    accept = {'message': 'build', 'trip': trip.model_dump(mode='json', exclude_none=True),
              'suggestionDecision': {'proposalId': data['proposalId'], 'action': 'accept', 'acceptedIds': ['park']}}
    built = client.post('/api/chat', json=accept).json()
    assert built['status'] == 'ready', built['reply']
    assert built['extracted']['plannerConstraints']['startsFromHotel'] is True


def test_hotel_legs_use_real_times_and_switch_long_walks_to_transit(monkeypatch):
    monkeypatch.setattr(travel, 'configured', lambda: True)
    monkeypatch.setattr(travel, 'compute_route_matrix', lambda o, d, mode, departure_time=None: {
        (i, j): ((2400 if mode == 'WALK' else 900), 2000) for i in range(len(o)) for j in range(len(d))})
    trip = make_trip(hotel={'id': 'h', 'name': 'H', 'place': {'name': 'H', 'lat': 48.86, 'lng': 2.34}})
    problem = PlanningConstraints.model_validate({'activities': [
        {'id': 'park', 'title': 'Park', 'place': {'name': 'Park', 'lat': 48.85, 'lng': 2.3}, 'durationMinutes': 60,
         'windows': [{'date': '2026-11-20', 'start': '09:00', 'end': '18:00'}]}]})
    enriched, warnings = travel._with_hotel(problem, trip)
    assert enriched.startsFromHotel and not warnings
    legs = {(l.fromId, l.toId): l for l in enriched.hotelLegs}
    assert legs[(HOTEL_ID, 'park')].mode == 'TRANSIT' and legs[(HOTEL_ID, 'park')].durationMinutes == 15
    assert legs[('park', HOTEL_ID)].bufferedMinutes == 25


def test_days_start_after_travelling_from_the_hotel_and_end_in_time_to_return():
    trip = Trip(id='t', name='t', ownerId='u', startDate='2026-11-20', endDate='2026-11-20',
                details={'destination': 'Paris'})
    window = [{'date': '2026-11-20', 'start': '09:00', 'end': '18:00'}]
    leg = lambda f, t, m: TravelLeg(fromId=f, toId=t, durationMinutes=m, bufferedMinutes=m).model_dump()
    problem = PlanningConstraints.model_validate({
        'startsFromHotel': True, 'travelMinutes': 10,
        'activities': [{'id': a, 'title': a, 'place': {'name': a}, 'durationMinutes': 180, 'windows': window,
                        'required': True} for a in ('far', 'near')],
        'hotelLegs': [leg(HOTEL_ID, 'far', 60), leg('far', HOTEL_ID, 60), leg(HOTEL_ID, 'near', 5), leg('near', HOTEL_ID, 5)]})
    stops, _ = solve(trip, problem)
    by_id = {s.id: s for s in stops}
    first, last = sorted(stops, key=lambda s: s.start)[0], sorted(stops, key=lambda s: s.start)[-1]
    assert first.start[11:16] >= ('10:00' if first.id == 'far' else '09:05')
    assert last.end[11:16] <= ('17:00' if last.id == 'far' else '17:55')
    assert set(by_id) == {'far', 'near'}


def test_hotel_legs_for_removed_activities_are_dropped():
    problem = PlanningConstraints.model_validate({
        'activities': [{'id': 'a', 'title': 'a', 'place': {'name': 'a'}, 'durationMinutes': 60,
                        'windows': [{'date': '2026-11-20', 'start': '09:00', 'end': '18:00'}]}],
        'hotelLegs': [{'fromId': HOTEL_ID, 'toId': 'gone', 'durationMinutes': 5, 'bufferedMinutes': 5},
                      {'fromId': HOTEL_ID, 'toId': 'a', 'durationMinutes': 5, 'bufferedMinutes': 5}]})
    assert [l.toId for l in problem.hotelLegs] == ['a']


def test_unknown_price_does_not_rank_as_cheapest():
    cards = hotels.rank(options(('Unknown', 0), ('Known', 15000), ('Other', 18000)).hotels, make_trip(),
                        HotelRequest(budgetPerNight=200, maxTravelMinutes=None))
    assert [c.name for c in cards] == ['Known', 'Other', 'Unknown']


def test_only_long_walks_switch_to_transit(monkeypatch):
    def fake_matrix(origins, destinations, mode, departure_time=None):
        walk = {(0, 0): (300, 400), (0, 1): (1800, 2400), (1, 0): (1800, 2400), (1, 1): (300, 400)}
        if mode == 'WALK':
            return walk
        return {(o, d): (240, 400) for o in range(len(origins)) for d in range(len(destinations))}
    monkeypatch.setattr(travel, 'compute_route_matrix', fake_matrix)
    places = [Place(name='A', lat=1, lng=1), Place(name='B', lat=2, lng=2)]
    result = travel.travel_minutes(places, places, 'WALK')
    assert result[(0, 0)][1] == 'WALK' and result[(1, 1)][1] == 'WALK'
    assert result[(0, 1)][1] == 'TRANSIT' and result[(1, 0)][1] == 'TRANSIT'


@pytest.mark.parametrize('live', [True, False])
def test_planner_is_told_whether_live_travel_times_are_on(monkeypatch, live):
    prompts = []

    class Stop(Exception):
        pass

    def fake_ask(prompt, schema, **kwargs):
        prompts.append(prompt)
        raise Stop
    monkeypatch.setattr(llm, 'ask_json', fake_ask)
    monkeypatch.setattr(travel, 'configured', lambda: live)
    from backend.schemas import ChatRequest
    with pytest.raises(Stop):
        planner.extract(ChatRequest(message='Plan it', trip=make_trip()))
    assert f'"liveTravelTimes": {str(live).lower()}' in prompts[0]


def test_hotel_reply_is_told_not_to_count_options():
    assert 'Never state how many' in hotels.INSTRUCTIONS


def test_days_that_cannot_be_filled_are_left_empty_with_a_warning():
    trip = Trip(id='t', name='t', ownerId='u', startDate='2026-11-20', endDate='2026-11-22',
                details={'destination': 'Vancouver'}, anchors=['UBC'])
    problem = PlanningConstraints.model_validate({'activities': [
        {'id': 'ubc', 'title': 'UBC', 'place': {'name': 'UBC'}, 'durationMinutes': 120, 'anchorIndices': [0],
         'windows': [{'date': '2026-11-20', 'start': '10:00', 'end': '14:00'}]}]})
    stops, warnings = solve(trip, problem)
    assert [s.id for s in stops] == ['ubc']
    assert any('Nothing is planned on 2026-11-21, 2026-11-22 yet' in w for w in warnings)


def test_a_real_must_do_conflict_is_still_reported():
    trip = Trip(id='t', name='t', ownerId='u', startDate='2026-11-20', endDate='2026-11-21',
                details={'destination': 'Vancouver'}, anchors=['A', 'B'])
    window = [{'date': '2026-11-20', 'start': '10:00', 'end': '12:00'}]
    problem = PlanningConstraints.model_validate({'activities': [
        {'id': x.lower(), 'title': x, 'place': {'name': x}, 'durationMinutes': 120, 'anchorIndices': [i],
         'windows': window} for i, x in enumerate('AB')]})
    with pytest.raises(Exception) as err:
        solve(trip, problem)
    assert any('No overlap' in c for c in err.value.conflicts)
