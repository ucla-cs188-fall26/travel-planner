import re
from typing import Literal

Level = Literal['none', 'reason', 'evidence']
DEFAULT_LEVEL: Level = 'reason'

ESTIMATE = 'estimate'
ASSUMPTION = 'assumption'
MUST_KNOW = 'must_know'
NOTE = 'note'

SHORT_ESTIMATE = 'Hours, prices and travel times are estimates.'
MAX_REASON_NOTES = 2
MAX_NOTE_WORDS = 15
REPLY_SENTENCES = {'none': 1, 'reason': 2}

_SENTENCE_END = re.compile(r'(?<=[.!?])\s+(?=["“(\[]?[A-Z0-9])')
_ABBREVIATIONS = ('e.g.', 'i.e.', 'etc.', 'approx.', 'St.', 'Mt.', 'Dr.', 'vs.', 'U.S.')


class Tagged(str):
    kind = NOTE


def tag(text: str, kind: str) -> Tagged:
    value = Tagged(text)
    value.kind = kind
    return value


def kind_of(warning: str) -> str:
    return getattr(warning, 'kind', NOTE)


def sentences(text: str) -> list[str]:
    parts: list[str] = []
    for piece in _SENTENCE_END.split(' '.join(text.split())):
        if parts and parts[-1].endswith(_ABBREVIATIONS):
            parts[-1] = f'{parts[-1]} {piece}'
        elif piece:
            parts.append(piece)
    return parts


def first_sentences(text: str, count: int) -> str:
    return ' '.join(sentences(text)[:count])


def clip_words(text: str, limit: int = MAX_NOTE_WORDS) -> str:
    words = text.split()
    if len(words) <= limit:
        return text
    return ' '.join(words[:limit]).rstrip(',;:') + '…'


def filter_warnings(warnings: list[str], level: Level) -> list[str]:
    if level == 'evidence':
        return [str(w) for w in warnings]
    must_know = [first_sentences(w, 1) for w in warnings if kind_of(w) == MUST_KNOW]
    if level == 'none':
        return list(dict.fromkeys(must_know))
    estimate = [SHORT_ESTIMATE] if any(kind_of(w) == ESTIMATE for w in warnings) else []
    candidates = ([w for w in warnings if kind_of(w) == NOTE]
                  + [w for w in warnings if kind_of(w) == ASSUMPTION])
    notes = [clip_words(first_sentences(w, 1)) for w in candidates][:MAX_REASON_NOTES]
    return list(dict.fromkeys([*must_know, *estimate, *notes]))


def shorten_text(text: str, level: Level, *, keep_bullets: bool = False) -> str:
    if level == 'evidence' or not text:
        return text
    lines = text.splitlines()
    bullets = [line for line in lines if line.lstrip().startswith(('- ', '* ', '• '))] if keep_bullets else []
    prose = ' '.join(line.strip() for line in lines if line not in bullets and line.strip())
    short = first_sentences(prose, REPLY_SENTENCES[level]) or prose
    return '\n'.join([short, *bullets]) if bullets else short


def prompt_rule(level: Level) -> str:
    if level == 'none':
        return ('EXPLANATION LEVEL none: reply is ONE short sentence stating what you did or need '
                '(e.g. "Added 2 places to your itinerary."). assumptions is an empty list. '
                'Activity notes follow the rules above unchanged.')
    if level == 'reason':
        return ('EXPLANATION LEVEL reason: reply is at most 2 short sentences. assumptions has at most 2 items, '
                'each one short sentence of about 15 words. Activity notes follow the rules above unchanged.')
    return 'EXPLANATION LEVEL evidence: give the full detail described above.'
