import pytest

from backend import planner
from backend.constraints import Activity


def activity(notes, source=None):
    return Activity.model_validate({'id': 'a', 'title': 'Museum', 'place': {'name': 'Museum'}, 'durationMinutes': 120,
                                    'costCents': 1500, 'notes': notes, 'sourceUrl': source,
                                    'windows': [{'date': '2026-11-20', 'start': '09:00', 'end': '18:00'}]})


@pytest.mark.parametrize('notes, reason, status', [
    ('Great views. Hours and price unconfirmed.', 'Great views.', 'unconfirmed'),
    ('Free stroll toward Concorde; hours unconfirmed.', 'Free stroll toward Concorde.', 'hours_unconfirmed'),
    ('Classic plates. Price unconfirmed.', 'Classic plates.', 'price_unconfirmed'),
    ('Hilltop lanes, free to enter; hours and prices are unconfirmed', 'Hilltop lanes, free to enter.', 'unconfirmed'),
    ('A calm garden walk.', 'A calm garden walk.', 'verified'),
])
def test_unconfirmed_label_moves_from_notes_to_verification(notes, reason, status):
    card = planner.suggestion_card(activity(notes))
    assert card.reason == reason
    assert card.verification == status


def test_source_url_is_kept_only_for_web_pages():
    assert planner.suggestion_card(activity('Nice.', 'https://www.louvre.fr/en')).sourceUrl == 'https://www.louvre.fr/en'
    assert planner.suggestion_card(activity('Nice.', 'louvre.fr')).sourceUrl is None
    assert planner.suggestion_card(activity('Nice.', 'javascript:alert(1)')).sourceUrl is None
    assert planner.suggestion_card(activity('Nice.')).sourceUrl is None


def test_label_only_notes_fall_back_to_a_default_reason():
    card = planner.suggestion_card(activity('Opening hours unconfirmed.'))
    assert card.reason and card.verification == 'hours_unconfirmed'
