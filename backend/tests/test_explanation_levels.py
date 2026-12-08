import pytest

from backend import explain, llm, planner
from backend.explain import ASSUMPTION, ESTIMATE, MUST_KNOW, SHORT_ESTIMATE, filter_warnings, shorten_text, tag
from backend.schemas import ChatRequest, Question, Trip
from backend.solver import ESTIMATE_NOTICE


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


def test_none_keeps_only_must_know_items():
    kept = filter_warnings(sample_warnings(), 'none')
    assert kept == [
        '2027-03-10: about USD 40.00 over the daily budget because of must-do visits.',
        '"Eiffel Tower" falls outside your usual hours (09:00–18:00) because it is a must-do.',
        'Nothing is planned on 2027-03-12 yet.',
    ]


def test_reason_keeps_must_know_the_short_estimate_line_and_at_most_two_short_notes():
    kept = filter_warnings(sample_warnings(), 'reason')
    must_know = filter_warnings(sample_warnings(), 'none')
    assert kept[:len(must_know)] == must_know
    assert kept[len(must_know)] == SHORT_ESTIMATE
    notes = kept[len(must_know) + 1:]
    assert len(notes) == 2
    assert all(len(n.rstrip('…').split()) <= explain.MAX_NOTE_WORDS for n in notes)
    assert ESTIMATE_NOTICE not in kept
    assert notes[0].startswith('Long walk from "Louvre" to "Orsay"')


def test_evidence_keeps_everything_unchanged():
    warnings = sample_warnings()
    assert filter_warnings(warnings, 'evidence') == [str(w) for w in warnings]


def test_must_know_warnings_survive_every_level():
    for level in ('none', 'reason', 'evidence'):
        kept = ' '.join(filter_warnings(sample_warnings(), level))
        assert 'over the daily budget' in kept and 'outside your usual hours' in kept and 'Nothing is planned' in kept


def test_replies_are_cut_to_the_level_but_conflict_lists_are_kept():
    reply = 'Added 2 places to your itinerary. I kept the Louvre on Wednesday. Prices are estimates, e.g. tickets.'
    assert shorten_text(reply, 'none') == 'Added 2 places to your itinerary.'
    assert shorten_text(reply, 'reason') == 'Added 2 places to your itinerary. I kept the Louvre on Wednesday.'
    assert shorten_text(reply, 'evidence') == reply
    conflict = 'I could not create a schedule satisfying all required constraints:\n- Required visit: A.\n- No overlap: A / B.'
    assert shorten_text(conflict, 'none', keep_bullets=True) == conflict


def test_chat_without_a_level_behaves_like_reason(monkeypatch):
    prompts = []

    class Stop(Exception):
        pass

    def fake_ask(prompt, schema, **kwargs):
        prompts.append(prompt)
        raise Stop
    monkeypatch.setattr(llm, 'ask_json', fake_ask)
    trip = Trip(id='t', name='Paris', ownerId='u', memberIds=['u'], startDate='2027-03-10', endDate='2027-03-11',
                details={'destination': 'Paris'}, anchors=['Louvre'])
    request = ChatRequest(message='Plan it', trip=trip)
    assert request.explanationLevel == 'reason'
    with pytest.raises(Stop):
        planner.extract(request)
    assert explain.prompt_rule('reason') in prompts[0]


@pytest.mark.parametrize('level, expected', [
    ('none', 'Try fewer suggested places, or tell me which requirement you would like to adjust.'),
    ('evidence', 'Try fewer suggested places, or tell me which requirement you would like to adjust.'),
])
def test_follow_up_prompts_follow_the_level(level, expected):
    question = Question(id='q', field='f', type='text', prompt=expected + ' Any detail helps.')
    shortened = planner._question(question, level).prompt
    assert shortened == (expected if level == 'none' else expected + ' Any detail helps.')


def _endpoint_setup():
    from fastapi.testclient import TestClient
    from backend.constraints import PlanningConstraints
    from backend.main import app
    trip = Trip(id='t', name='Paris', ownerId='u', memberIds=['u'], startDate='2026-11-20', endDate='2026-11-21',
                details={'destination': 'Paris'}, anchors=['Museum'])
    window = [{'date': d, 'start': '09:00', 'end': '18:00'} for d in ['2026-11-20', '2026-11-21']]
    problem = PlanningConstraints.model_validate({
        'travelMinutes': 30, 'assumptions': ['A balanced pace was assumed for both days of this short Paris trip.',
                                             'Museum hours were not confirmed for these dates.',
                                             'Lunch prices are rough estimates for a casual bistro.'],
        'activities': [{'id': x, 'title': x, 'place': {'name': x}, 'durationMinutes': 60, 'windows': window,
                        'required': True, 'anchorIndices': [0] if x == 'Museum' else []} for x in ('Museum', 'Lunch')]})
    return TestClient(app), trip, problem


@pytest.mark.parametrize('level', ['none', 'reason', 'evidence', None])
def test_chat_and_change_endpoints_return_warnings_for_the_level(monkeypatch, level):
    from backend.constraints import Extraction
    from backend.solver import solve
    client, trip, problem = _endpoint_setup()
    monkeypatch.delenv('GOOGLE_MAPS_API_KEY', raising=False)
    trip.stops, _ = solve(trip, problem)
    trip.details['plannerConstraints'] = problem.model_dump(mode='json')
    stop = trip.stops[-1]
    before = {'start': stop.start, 'end': stop.end}
    stop.start, stop.end = stop.start[:11] + '16:00:00', stop.end[:11] + '17:00:00'
    body = {'trip': trip.model_dump(mode='json'), 'diff': [{'stopId': stop.id, 'from': before,
                                                             'to': {'start': stop.start, 'end': stop.end}}]}
    if level:
        body['explanationLevel'] = level
    data = client.post('/api/itinerary/change', json=body).json()
    warnings = data['warnings']
    if level == 'none':
        assert warnings == []
    elif level == 'evidence':
        assert warnings[0] == ESTIMATE_NOTICE and len(warnings) >= 4
    else:
        assert warnings[0] == SHORT_ESTIMATE and len(warnings) <= 3
        assert all(len(w.rstrip('…').split()) <= explain.MAX_NOTE_WORDS for w in warnings)
