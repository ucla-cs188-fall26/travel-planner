from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .schemas import HotelSuggestion, Place, Question

CLOCK = r'^(?:[01]\d|2[0-3]):[0-5]\d$'
HOTEL_ID = 'hotel'
LATE_NIGHT_END_MINUTES = 180        # Late-night bedtimes up to 03:00 next day
LATE_NIGHT_MIN_START_MINUTES = 240  # Wake-up at or after 04:00 when bedtime wraps past midnight


def clock_minutes(clock: str) -> int:
    h, m = clock.split(':')
    return int(h) * 60 + int(m)


def format_clock(total_minutes: int) -> str:
    wrapped = total_minutes % 1440
    return f'{wrapped // 60:02d}:{wrapped % 60:02d}'


def active_hours_bounds(start: str, end: str) -> tuple[int, int]:
    start_min, end_min = clock_minutes(start), clock_minutes(end)
    if end_min <= start_min:
        if end_min <= LATE_NIGHT_END_MINUTES and start_min >= LATE_NIGHT_MIN_START_MINUTES:
            end_min += 1440
        else:
            raise ValueError(
                'Active hours must end after they start, or use a late-night bedtime up to 03:00 next day.'
            )
    return start_min, end_min


class ConstraintModel(BaseModel):
    model_config = ConfigDict(extra='forbid')


class Hours(ConstraintModel):
    start: str = Field(default='09:00', pattern=CLOCK)
    end: str = Field(default='18:00', pattern=CLOCK)

    @model_validator(mode='after')
    def ordered(self):
        active_hours_bounds(self.start, self.end)
        return self

    @property
    def start_minutes(self) -> int:
        return clock_minutes(self.start)

    @property
    def end_minutes(self) -> int:
        return active_hours_bounds(self.start, self.end)[1]

    @property
    def ends_next_day(self) -> bool:
        return self.end_minutes >= 1440

    def label(self) -> str:
        suffix = ' (next day)' if self.ends_next_day else ''
        return f'{self.start}–{self.end}{suffix}'


class VisitWindow(ConstraintModel):
    date: date
    start: str = Field(pattern=CLOCK)
    end: str = Field(pattern=CLOCK)

    @model_validator(mode='after')
    def ordered(self):
        if self.end <= self.start:
            raise ValueError('Visit windows must end after they start.')
        return self


class Activity(ConstraintModel):
    id: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=200)
    place: Place
    category: Literal['food', 'sight', 'activity', 'transit', 'lodging', 'free'] = 'sight'
    durationMinutes: int = Field(ge=15, le=720)
    windows: list[VisitWindow] = Field(min_length=1, max_length=28)
    required: bool = False
    anchorIndices: list[int] = Field(default_factory=list, max_length=40)
    fixedStart: datetime | None = None
    costCents: int = Field(default=0, ge=0, le=100_000_000)
    preferenceScore: int = Field(default=1, ge=1, le=100)
    notes: str = Field(default='', max_length=2000)
    sourceUrl: str | None = Field(default=None, max_length=500)

    @field_validator('sourceUrl', mode='before')
    @classmethod
    def web_url_only(cls, value):
        if not isinstance(value, str):
            return None
        value = value.strip()
        return value if value.startswith(('https://', 'http://')) and ' ' not in value and len(value) <= 500 else None

    @model_validator(mode='after')
    def local_fixed_start(self):
        if self.fixedStart and (self.fixedStart.tzinfo is not None or
                                self.fixedStart.second or self.fixedStart.microsecond):
            raise ValueError('fixedStart must be destination-local, on a whole minute, without an offset.')
        return self


class Before(ConstraintModel):
    beforeId: str
    afterId: str
    gapMinutes: int = Field(default=0, ge=0, le=1440)


class TravelLeg(ConstraintModel):
    fromId: str = Field(min_length=1, max_length=64)
    toId: str = Field(min_length=1, max_length=64)
    mode: Literal['WALK', 'TRANSIT', 'DRIVE', 'BICYCLE'] = 'WALK'
    durationMinutes: int = Field(ge=0, le=720)
    bufferedMinutes: int = Field(ge=0, le=720)
    distanceMeters: int | None = Field(default=None, ge=0)
    walkMinutes: int | None = Field(default=None, ge=0, le=720)
    transitSummary: str | None = Field(default=None, max_length=300)
    estimated: bool = False


class PlanningConstraints(ConstraintModel):
    version: Literal[1] = 1
    currency: Literal['USD'] = 'USD'
    activeHours: Hours = Field(default_factory=Hours)
    dailyBudgetCents: int | None = Field(default=None, ge=0, le=100_000_000)
    travelMinutes: int = Field(default=30, ge=0, le=180)
    travelBufferMinutes: int = Field(default=10, ge=0, le=60)
    walkTransitThresholdMinutes: int = Field(default=20, ge=1, le=120)
    travelMode: Literal['WALK', 'DRIVE', 'BICYCLE'] = 'WALK'
    travelLegs: list[TravelLeg] = Field(default_factory=list, max_length=1600)
    minActivitiesPerDay: int = Field(default=1, ge=0, le=12)
    maxActivitiesPerDay: int = Field(default=5, ge=1, le=12)
    activities: list[Activity] = Field(min_length=1, max_length=40)
    before: list[Before] = Field(default_factory=list, max_length=80)
    assumptions: list[str] = Field(default_factory=list, max_length=20)
    startsFromHotel: bool = False
    hotelLegs: list[TravelLeg] = Field(default_factory=list, max_length=200)

    @model_validator(mode='after')
    def references(self):
        ids = [a.id for a in self.activities]
        id_set = set(ids)
        if len(id_set) != len(ids):
            raise ValueError('Activity IDs must be unique.')
        if self.minActivitiesPerDay > self.maxActivitiesPerDay:
            raise ValueError('Daily minimum exceeds daily maximum.')
        for edge in self.before:
            if edge.beforeId not in id_set or edge.afterId not in id_set or edge.beforeId == edge.afterId:
                raise ValueError('Ordering references must name two different existing activities.')
        for leg in self.travelLegs:
            if leg.fromId not in id_set or leg.toId not in id_set or leg.fromId == leg.toId:
                raise ValueError('Travel leg references must name two different existing activities.')
        self.hotelLegs = [leg for leg in self.hotelLegs
                          if (leg.fromId == HOTEL_ID) != (leg.toId == HOTEL_ID)
                          and (leg.toId if leg.fromId == HOTEL_ID else leg.fromId) in id_set]
        return self


class Extraction(ConstraintModel):
    status: Literal['gathering', 'ready']
    reply: str = Field(min_length=1, max_length=4000)
    question: Question | None = None
    destination: str | None = None
    offerChoices: bool = False
    constraints: PlanningConstraints | None = None

    @model_validator(mode='after')
    def ready_has_constraints(self):
        if self.status == 'ready' and self.constraints is None:
            raise ValueError('A ready response needs constraints.')
        if self.status == 'gathering' and self.question is None:
            raise ValueError('Ask a question when more information is needed.')
        return self


class InitialExtraction(Extraction):
    @model_validator(mode='after')
    def include_additional_places(self):
        if self.status == 'ready' and not any(
            not a.required and not a.anchorIndices and a.fixedStart is None for a in self.constraints.activities
        ):
            raise ValueError('Include optional real places beyond the must-do anchors for the user to choose from.')
        return self


class HotelOption(ConstraintModel):
    name: str = Field(min_length=1, max_length=200)
    address: str = Field(default='', max_length=300)
    area: str = Field(default='', max_length=120)
    nightlyCostCents: int = Field(default=0, ge=0, le=100_000_000)
    notes: str = Field(default='', max_length=600)


class HotelExtraction(ConstraintModel):
    reply: str = Field(min_length=1, max_length=2000)
    hotels: list[HotelOption] = Field(min_length=3, max_length=8)


class HotelProposal(ConstraintModel):
    id: str = Field(min_length=1, max_length=64)
    context: str
    hotels: list[HotelSuggestion] = Field(min_length=1, max_length=5)


class SuggestionProposal(ConstraintModel):
    id: str = Field(min_length=1, max_length=64)
    context: str
    constraints: PlanningConstraints
    suggestionIds: list[str] = Field(min_length=1, max_length=40)
