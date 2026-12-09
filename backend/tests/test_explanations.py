import pytest
from fastapi.testclient import TestClient

from backend import explain, llm, planner
from backend.constraints import Extraction, PlanningConstraints
from backend.explain import ASSUMPTION, ESTIMATE, MUST_KNOW, SHORT_ESTIMATE, filter_warnings, shorten_text, tag
from backend.main import app
from backend.schemas import ChatRequest, Question, Trip
from backend.solver import ESTIMATE_NOTICE, solve

MUST_KNOW_SHORT = [
    '2027-03-10: about USD 40.00 over the daily budget because of must-do visits.',
    '"Eiffel Tower" falls outside your usual hours (09:00–18:00) because it is a must-do.',
    'Nothing is planned on 2027-03-12 yet.',
]


@pytest.fixture(autouse=True)
def disable_live_maps(monkeypatch):
    monkeypatch.delenv('GOOGLE_MAPS_API_KEY', raising=False)


def sample_warnings():
    return [
        tag(ESTIMATE_NOTICE, ESTIMATE),
        tag('No pace, interests or dietary needs were given, so a balanced pace and 09:00–18:00 active hours '
            'were assumed for every day of the trip.', ASSUMPTION),
        tag('Louvre hours are confirmed on its site. Wednesday and Friday it stays open until 21:00.', ASSUMPTION),
        tag('Eiffel Tower lift prices could not be verified.', ASSUMPTION),
        'Long walk from "Louvre" to "Orsay" (~25 min); no faster public transit route was found.',
        tag('2027-03-10: about USD 40.00 over the daily budget because of must-do visits.', MUST_KNOW),
        tag('"Eiffel Tower" falls outside your usual hours (09:00–18:00) because it is a must-do.', MUST_KNOW),
        tag('Nothing is planned on 2027-03-12 yet. Ask the planner to add something for those days.', MUST_KNOW),
    ]


def test_warnings_keep_must_know_the_short_estimate_line_and_at_most_two_short_notes():
    kept = filter_warnings(sample_warnings())
    assert kept[:3] == MUST_KNOW_SHORT
    assert kept[3] == SHORT_ESTIMATE
    notes = kept[4:]
    assert len(notes) == 2
    assert all(len(n.rstrip('…').split()) <= explain.MAX_NOTE_WORDS for n in notes)
    assert ESTIMATE_NOTICE not in kept
    assert notes[0].startswith('Long walk from "Louvre" to "Orsay"')


def test_must_know_warnings_are_always_kept():
    only_must_know = [w for w in sample_warnings() if explain.kind_of(w) == MUST_KNOW]
    assert filter_warnings(only_must_know) == MUST_KNOW_SHORT


def test_replies_are_cut_to_two_sentences_but_conflict_lists_are_kept():
    reply = 'Added 2 places to your itinerary. I kept the Louvre on Wednesday. Prices are estimates, e.g. tickets.'
    assert shorten_text(reply) == 'Added 2 places to your itinerary. I kept the Louvre on Wednesday.'
    conflict = 'I could not create a schedule satisfying all required constraints:\n- Required visit: A.\n- No overlap: A / B.'
    assert shorten_text(conflict, keep_bullets=True) == conflict


def test_extraction_prompt_includes_the_length_rule(monkeypatch):
    prompts = []

    class Stop(Exception):
        pass

    def fake_ask(prompt, schema, **kwargs):
        prompts.append(prompt)
        raise Stop
    monkeypatch.setattr(llm, 'ask_json', fake_ask)
    trip = Trip(id='t', name='Paris', ownerId='u', memberIds=['u'], startDate='2027-03-10', endDate='2027-03-11',
                details={'destination': 'Paris'}, anchors=['Louvre'])
    with pytest.raises(Stop):
        planner.extract(ChatRequest(message='Plan it', trip=trip))
    assert explain.PROMPT_RULE in prompts[0]


def test_follow_up_prompts_are_shortened():
    prompt = 'Try fewer suggested places, or tell me which requirement you would like to adjust.'
    question = Question(id='q', field='f', type='text', prompt=prompt + ' Any detail helps. Thanks for waiting.')
    assert planner._question(question).prompt == prompt + ' Any detail helps.'


def _change_body():
    trip = Trip(id='t', name='Paris', ownerId='u', memberIds=['u'], startDate='2026-11-20', endDate='2026-11-21',
                details={'destination': 'Paris'}, anchors=['Museum'])
    window = [{'date': d, 'start': '09:00', 'end': '18:00'} for d in ['2026-11-20', '2026-11-21']]
    problem = PlanningConstraints.model_validate({
        'travelMinutes': 30, 'assumptions': ['A balanced pace was assumed for both days of this short Paris trip.',
                                             'Museum hours were not confirmed for these dates.',
                                             'Lunch prices are rough estimates for a casual bistro.'],
        'activities': [{'id': x, 'title': x, 'place': {'name': x}, 'durationMinutes': 60, 'windows': window,
                        'required': True, 'anchorIndices': [0] if x == 'Museum' else []} for x in ('Museum', 'Lunch')]})
    trip.stops, _ = solve(trip, problem)
    trip.details['plannerConstraints'] = problem.model_dump(mode='json')
    stop = trip.stops[-1]
    before = {'start': stop.start, 'end': stop.end}
    stop.start, stop.end = stop.start[:11] + '16:00:00', stop.end[:11] + '17:00:00'
    return {'trip': trip.model_dump(mode='json'), 'diff': [{'stopId': stop.id, 'from': before,
                                                             'to': {'start': stop.start, 'end': stop.end}}]}


@pytest.mark.parametrize('old_level', [None, 'none', 'evidence', 'anything'])
def test_change_endpoint_returns_short_warnings_and_ignores_an_old_explanation_level(old_level):
    body = _change_body()
    if old_level:
        body['explanationLevel'] = old_level
    resp = TestClient(app).post('/api/itinerary/change', json=body)
    assert resp.status_code == 200, resp.text
    warnings = resp.json()['warnings']
    assert warnings[0] == SHORT_ESTIMATE and len(warnings) <= 3
    assert all(len(w.rstrip('…').split()) <= explain.MAX_NOTE_WORDS for w in warnings)


def test_suggestion_with_a_source_url_includes_it_in_the_chat_response(monkeypatch):
    trip = Trip(id='t', name='Paris', ownerId='u', memberIds=['u'], startDate='2026-12-05', endDate='2026-12-05',
                details={'destination': 'Paris'}, anchors=['Musée d’Orsay'])
    window = [{'date': '2026-12-05', 'start': '09:00', 'end': '20:00'}]
    constraints = PlanningConstraints.model_validate({'activities': [
        {'id': 'orsay', 'title': 'Musée d’Orsay', 'place': {'name': 'Musée d’Orsay'}, 'durationMinutes': 120,
         'windows': window, 'required': True, 'anchorIndices': [0]},
        {'id': 'garnier', 'title': 'Palais Garnier', 'place': {'name': 'Palais Garnier'}, 'durationMinutes': 90,
         'windows': window, 'notes': 'Opulent opera house.', 'sourceUrl': 'https://www.operadeparis.fr/en/visits'},
        {'id': 'tuileries', 'title': 'Tuileries Garden', 'place': {'name': 'Tuileries Garden'}, 'durationMinutes': 60,
         'windows': window, 'notes': 'Calm garden walk.'},
    ]})
    monkeypatch.setattr(planner, 'extract', lambda _: Extraction(status='ready', reply='Pick any extras.',
                                                                 destination='Paris', constraints=constraints))
    body = {'message': 'Plan it', 'trip': trip.model_dump(mode='json', exclude_none=True)}
    resp = TestClient(app).post('/api/chat', json=body)
    assert resp.status_code == 200, resp.text
    cards = {s['id']: s for s in resp.json()['suggestions']}
    assert cards['garnier']['sourceUrl'] == 'https://www.operadeparis.fr/en/visits'
    assert 'sourceUrl' not in cards['tuileries']
