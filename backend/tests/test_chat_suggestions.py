"""Tests for selectable suggestion cards on existing itineraries and preserving unaffected days."""
from fastapi.testclient import TestClient
import pytest

from backend import planner
from backend.constraints import Extraction, PlanningConstraints
from backend.main import app
from backend.schemas import Place, Stop, Trip


@pytest.fixture(autouse=True)
def disable_live_maps(monkeypatch):
    monkeypatch.delenv('GOOGLE_MAPS_API_KEY', raising=False)


def _existing_trip() -> Trip:
    return Trip(
        id='paris-existing',
        name='Paris',
        ownerId='user',
        memberIds=['user'],
        startDate='2026-12-05',
        endDate='2026-12-07',
        status='planned',
        details={'destination': 'Paris'},
        anchors=['Musée d’Orsay'],
        stops=[
            Stop(
                id='orsay', day=1, title='Musée d’Orsay',
                start='2026-12-05T10:00:00', end='2026-12-05T12:00:00',
                place=Place(name='Musée d’Orsay'), category='sight', locked=False,
            ),
            Stop(
                id='rooftop', day=3, title='Galeries Lafayette Rooftop',
                start='2026-12-07T11:00:00', end='2026-12-07T13:00:00',
                place=Place(name='Galeries Lafayette'), category='sight', locked=False,
            ),
            Stop(
                id='dinner', day=3, title='Marais Dinner',
                start='2026-12-07T20:00:00', end='2026-12-07T22:00:00',
                place=Place(name='Le Marais Bistro'), category='food', locked=False,
            ),
        ],
    )


def _base_activities():
    return [
        {
            'id': 'orsay', 'title': 'Musée d’Orsay', 'place': {'name': 'Musée d’Orsay'},
            'category': 'sight', 'durationMinutes': 120,
            'windows': [{'date': '2026-12-05', 'start': '09:00', 'end': '18:00'}],
            'required': True, 'anchorIndices': [0], 'costCents': 1800, 'preferenceScore': 90,
        },
        {
            'id': 'rooftop', 'title': 'Galeries Lafayette Rooftop', 'place': {'name': 'Galeries Lafayette'},
            'category': 'sight', 'durationMinutes': 120,
            'windows': [{'date': '2026-12-07', 'start': '10:00', 'end': '18:00'}],
            'required': True, 'costCents': 0, 'preferenceScore': 80,
        },
        {
            'id': 'dinner', 'title': 'Marais Dinner', 'place': {'name': 'Le Marais Bistro'},
            'category': 'food', 'durationMinutes': 120,
            'windows': [{'date': '2026-12-07', 'start': '19:00', 'end': '23:00'}],
            'required': True, 'costCents': 4500, 'preferenceScore': 85,
        },
    ]


def _monday_option(sid: str, title: str, *, required: bool = False):
    return {
        'id': sid, 'title': title, 'place': {'name': title},
        'category': 'sight', 'durationMinutes': 120,
        'windows': [{'date': '2026-12-07', 'start': '13:00', 'end': '19:30'}],
        'required': required, 'costCents': 1500, 'preferenceScore': 70,
        'notes': f'Great Monday stop in Paris: {title}.',
    }


def _chat_body(trip: Trip, message: str, decision: dict | None = None) -> dict:
    body = {
        'message': message,
        'trip': trip.model_dump(mode='json', exclude_none=True),
        'groupPreferences': None,
        'recentMessages': [],
    }
    if decision is not None:
        body['suggestionDecision'] = decision
    return body


def test_existing_itinerary_offers_selectable_cards_and_preserves_other_days(monkeypatch):
    client = TestClient(app)
    trip = _existing_trip()
    constraints = PlanningConstraints.model_validate({
        'activeHours': {'start': '09:00', 'end': '22:30'},
        'minActivitiesPerDay': 0,
        'maxActivitiesPerDay': 5,
        'activities': [
            *_base_activities(),
            _monday_option('garnier', 'Palais Garnier'),
            _monday_option('orangerie', 'Musée de l’Orangerie'),
            _monday_option('picasso', 'Musée Picasso'),
        ],
    })
    monkeypatch.setattr(
        planner, 'extract',
        lambda _: Extraction(
            status='ready',
            reply='I added three Monday options as selectable cards — pick the ones you want.',
            destination='Paris',
            offerChoices=True,
            constraints=constraints,
        ),
    )

    resp = client.post('/api/chat', json=_chat_body(trip, 'Give me a list of more activities for Monday Dec 7'))
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data['status'] == 'gathering'
    assert 'itinerary' not in data
    assert data['canSkipSuggestions'] is True
    assert {s['id'] for s in data['suggestions']} == {'garnier', 'orangerie', 'picasso'}

    # Accept ONLY Picasso Museum and verify Saturday & existing Monday times do NOT move.
    trip.details.update(data['extracted'])
    monkeypatch.setattr(planner, 'extract', lambda _: pytest.fail('Must reuse pending proposal without calling LLM'))
    accept = client.post('/api/chat', json=_chat_body(
        trip,
        'Add Musée Picasso to my itinerary.',
        {'proposalId': data['proposalId'], 'action': 'accept', 'acceptedIds': ['picasso']},
    ))
    assert accept.status_code == 200, accept.text
    accepted_data = accept.json()
    assert accepted_data['status'] == 'ready'
    by_id = {s['id']: s for s in accepted_data['itinerary']}
    assert set(by_id) == {'orsay', 'rooftop', 'dinner', 'picasso'}
    # Unrelated Saturday stop and existing Monday stops stayed at their exact original times!
    assert (by_id['orsay']['start'], by_id['orsay']['end']) == ('2026-12-05T10:00:00', '2026-12-05T12:00:00')
    assert (by_id['rooftop']['start'], by_id['rooftop']['end']) == ('2026-12-07T11:00:00', '2026-12-07T13:00:00')
    assert (by_id['dinner']['start'], by_id['dinner']['end']) == ('2026-12-07T20:00:00', '2026-12-07T22:00:00')
    # Newly selected stop placed on Monday between 13:30 and 19:30
    assert by_id['picasso']['day'] == 3
    assert '2026-12-07T13:30:00' <= by_id['picasso']['start']
    assert by_id['picasso']['end'] <= '2026-12-07T19:30:00'


def test_existing_itinerary_skip_suggestions_leaves_itinerary_unchanged(monkeypatch):
    client = TestClient(app)
    trip = _existing_trip()
    constraints = PlanningConstraints.model_validate({
        'activeHours': {'start': '09:00', 'end': '22:30'},
        'minActivitiesPerDay': 0,
        'maxActivitiesPerDay': 5,
        'activities': [*_base_activities(), _monday_option('picasso', 'Musée Picasso')],
    })
    monkeypatch.setattr(
        planner, 'extract',
        lambda _: Extraction(status='ready', reply='Pick an option.', offerChoices=True, constraints=constraints),
    )
    first = client.post('/api/chat', json=_chat_body(trip, 'Any ideas for Monday?')).json()
    trip.details.update(first['extracted'])

    skip = client.post('/api/chat', json=_chat_body(
        trip,
        'Skip these suggested places.',
        {'proposalId': first['proposalId'], 'action': 'skip', 'acceptedIds': []},
    ))
    assert skip.status_code == 200, skip.text
    skip_data = skip.json()
    assert skip_data['status'] == 'gathering'
    assert 'itinerary' not in skip_data
    assert skip_data['extracted']['pendingProposal'] is None


def test_offer_choices_tolerates_many_options_even_if_llm_marks_them_required(monkeypatch):
    client = TestClient(app)
    trip = _existing_trip()
    # 6 two-hour Monday options (12h) could never all fit on Monday at once, but with offerChoices=True
    # they must be demoted to optional candidates and returned as selectable cards instead of UNSAT!
    constraints = PlanningConstraints.model_validate({
        'activeHours': {'start': '09:00', 'end': '22:30'},
        'minActivitiesPerDay': 0,
        'maxActivitiesPerDay': 5,
        'activities': [
            *_base_activities(),
            *[_monday_option(f'opt{i}', f'Monday Option {i}', required=True) for i in range(6)],
        ],
    })
    monkeypatch.setattr(
        planner, 'extract',
        lambda _: Extraction(status='ready', reply='Six options as cards.', offerChoices=True, constraints=constraints),
    )
    resp = client.post('/api/chat', json=_chat_body(trip, 'Give me 6 Monday options'))
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data['status'] == 'gathering'
    assert len(data['suggestions']) == 6


def test_reply_mentioning_selectable_cards_triggers_cards_even_without_flag(monkeypatch):
    client = TestClient(app)
    trip = _existing_trip()
    constraints = PlanningConstraints.model_validate({
        'activeHours': {'start': '09:00', 'end': '22:30'},
        'minActivitiesPerDay': 0,
        'maxActivitiesPerDay': 5,
        'activities': [*_base_activities(), _monday_option('garnier', 'Palais Garnier'), _monday_option('picasso', 'Musée Picasso')],
    })
    monkeypatch.setattr(
        planner, 'extract',
        lambda _: Extraction(
            status='ready',
            reply="I've added two options as selectable cards — tick the ones you want.",
            offerChoices=False,
            constraints=constraints,
        ),
    )
    resp = client.post('/api/chat', json=_chat_body(trip, 'List Monday options'))
    assert resp.status_code == 200
    data = resp.json()
    assert data['status'] == 'gathering'
    assert {s['id'] for s in data['suggestions']} == {'garnier', 'picasso'}


def test_direct_add_proposes_changes_without_cards_and_keeps_unrelated_days_intact(monkeypatch):
    client = TestClient(app)
    trip = _existing_trip()
    constraints = PlanningConstraints.model_validate({
        'activeHours': {'start': '09:00', 'end': '22:30'},
        'minActivitiesPerDay': 0,
        'maxActivitiesPerDay': 5,
        'activities': [*_base_activities(), _monday_option('picasso', 'Musée Picasso', required=True)],
    })
    monkeypatch.setattr(
        planner, 'extract',
        lambda _: Extraction(
            status='ready',
            reply='Added Musée Picasso to Monday afternoon.',
            offerChoices=False,
            constraints=constraints,
        ),
    )
    resp = client.post('/api/chat', json=_chat_body(trip, 'Directly add Musée Picasso on Monday afternoon'))
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data['status'] == 'ready'
    assert not data.get('suggestions')
    by_id = {s['id']: s for s in data['itinerary']}
    assert set(by_id) == {'orsay', 'rooftop', 'dinner', 'picasso'}
    assert (by_id['orsay']['start'], by_id['orsay']['end']) == ('2026-12-05T10:00:00', '2026-12-05T12:00:00')
    assert (by_id['rooftop']['start'], by_id['rooftop']['end']) == ('2026-12-07T11:00:00', '2026-12-07T13:00:00')
    assert (by_id['dinner']['start'], by_id['dinner']['end']) == ('2026-12-07T20:00:00', '2026-12-07T22:00:00')
