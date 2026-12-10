from datetime import date, datetime, time, timedelta
from decimal import Decimal

import z3
from pydantic import ValidationError

from . import travel
from .explain import ASSUMPTION, ESTIMATE, MUST_KNOW, tag
from .constraints import HOTEL_ID, Hours, PlanningConstraints, format_clock
from .schemas import GroupPreferences, Stop, Trip

ESTIMATE_NOTICE = ('Opening hours and costs (USD per person) may come from web search and can be wrong or out of date. '
                   'Places marked unconfirmed, visit durations and travel times are estimates. '
                   'Check with each venue before you go. The budget covers scheduled activities only, excluding flights and accommodation.')


SCHEDULING_TYPES = {'valid', 'required', 'window', 'hours', 'overlap', 'daily_count', 'hotel', 'anchor', 'order'}


class PlanningError(ValueError):
    def __init__(self, conflicts: list[str], *, timeout: bool = False, details: list[dict] | None = None):
        super().__init__('; '.join(conflicts))
        self.conflicts = conflicts
        self.timeout = timeout
        self.details = details or []


def trip_dates(trip: Trip) -> list[date]:
    try:
        start, end = date.fromisoformat(trip.startDate), date.fromisoformat(trip.endDate)
    except ValueError as exc:
        raise PlanningError(['Set valid trip dates in YYYY-MM-DD format.']) from exc
    days = (end - start).days + 1
    if not 1 <= days <= 14:
        raise PlanningError(['This planner supports trips of 1–14 days. Adjust the trip dates.'])
    if len(trip.anchors) > 40:
        raise PlanningError(['This planner supports up to 40 must-do places.'])
    return [start + timedelta(days=i) for i in range(days)]


def minutes(clock: str) -> int:
    h, m = clock.split(':')
    return int(h) * 60 + int(m)


def local_start(value: str) -> datetime:
    try:
        dt = datetime.fromisoformat(value)
    except ValueError as exc:
        raise PlanningError(['A calendar event has an invalid date/time.']) from exc
    if dt.tzinfo is not None or dt.second or dt.microsecond:
        raise PlanningError(['Calendar events must use local times on whole minutes without a timezone offset.'])
    return dt


def prepare_constraints(raw: PlanningConstraints, trip: Trip,
                        group: GroupPreferences | None = None) -> PlanningConstraints:
    dates = trip_dates(trip)
    data = raw.model_dump(mode='json')
    prefs = group.merged.model_dump(exclude_none=True) if group else {}
    prefs.update(trip.overrides)
    if group and any(c.field == 'activeHours' for c in group.conflicts) and not prefs.get('activeHours'):
        raise PlanningError(['The group has no overlapping active hours. Agree on active hours first.'])
    if prefs.get('activeHours'):
        try:
            hours = Hours.model_validate(prefs['activeHours'])
        except ValidationError as exc:
            raise PlanningError(['Set valid active hours (end after start, or a late-night bedtime up to 03:00 next day).']) from exc
        # LLM windows may be narrower, but cannot widen the group's availability.
        start_min = max(raw.activeHours.start_minutes, hours.start_minutes)
        end_min = min(raw.activeHours.end_minutes, hours.end_minutes)
        if start_min >= end_min:
            raise PlanningError(['Planning constraints conflict with the group active hours or daily activity limit.'])
        data['activeHours'] = {
            'start': format_clock(start_min),
            'end': format_clock(end_min),
        }
    if prefs.get('budgetPerDay') is not None:
        try:
            budget = Decimal(str(prefs['budgetPerDay']))
            if not budget.is_finite() or not 0 <= budget <= 1_000_000:
                raise ValueError('Invalid budget')
            cents = int(budget * 100)
        except (ValueError, ArithmeticError) as exc:
            raise PlanningError(['Set a nonnegative daily budget in USD per person.']) from exc
        data['dailyBudgetCents'] = min(raw.dailyBudgetCents, cents) if raw.dailyBudgetCents is not None else cents
    cap = {'relaxed': 3, 'balanced': 5, 'packed': 7}.get(prefs.get('pace'), 12)
    data['maxActivitiesPerDay'] = min(raw.maxActivitiesPerDay, cap)

    by_id = {a['id']: a for a in data['activities']}
    for stop in trip.stops:
        if travel.is_auto_transit(stop) or not stop.locked:
            continue
        start, end = local_start(stop.start), local_start(stop.end)
        duration = int((end - start).total_seconds() // 60)
        if start.date() != end.date() or not 15 <= duration <= 720:
            raise PlanningError([f'Locked event "{stop.title}" must be a same-day activity of 15–720 minutes.'])
        existing = by_id.get(stop.id)
        if existing is None:
            # A missing price must not silently count as free against a budget.
            raise PlanningError([f'The LLM omitted locked event "{stop.title}". Ask it to include that event and its estimated cost.'])
        existing.update(id=stop.id, title=stop.title, place=stop.place.model_dump(exclude_none=True),
                        category=stop.category, durationMinutes=duration, required=True,
                        fixedStart=start.isoformat())

    try:
        prepared = PlanningConstraints.model_validate(data)
    except ValidationError as exc:
        raise PlanningError(['Planning constraints conflict with the group active hours or daily activity limit.']) from exc
    covered = set()
    for a in prepared.activities:
        if any(i < 0 or i >= len(trip.anchors) for i in a.anchorIndices):
            raise PlanningError([f'Invalid must-do reference for "{a.title}".'])
        covered.update(a.anchorIndices)
        if any(w.date not in dates for w in a.windows):
            raise PlanningError([f'The visit windows for "{a.title}" fall outside the trip dates.'])
    missing = [name for i, name in enumerate(trip.anchors) if i not in covered]
    if missing:
        raise PlanningError(['Missing required visits: ' + ', '.join(missing)])
    return prepared


def _snap_in_range(target: int, lo: int, hi: int, preferred_step: int) -> int:
    target = max(lo, min(hi, target))
    steps = (preferred_step, 5) if preferred_step > 5 else (preferred_step,)
    for step in steps:
        first = ((lo + step - 1) // step) * step
        if first > hi:
            continue
        down = (target // step) * step
        up = down + step
        candidates = [c for c in (down, up) if lo <= c <= hi]
        if candidates:
            return min(candidates, key=lambda c: (abs(c - target), c))
        return first
    return target


def _hotel_minutes(problem: PlanningConstraints) -> tuple[dict[str, int], dict[str, int]]:
    out = {leg.toId: leg.bufferedMinutes for leg in problem.hotelLegs if leg.fromId == HOTEL_ID}
    back = {leg.fromId: leg.bufferedMinutes for leg in problem.hotelLegs if leg.toId == HOTEL_ID}
    return out, back


def _spread_schedules(dates: list[date], problem: PlanningConstraints, pinned: dict[str, tuple[str, str]],
                      day_val: dict[int, int], start_val: dict[int, int], travel_gap,
                      old: dict[str, Stop] | None = None) -> dict[int, int]:
    activities = problem.activities
    ids = {a.id: i for i, a in enumerate(activities)}
    open_at, close_at = problem.activeHours.start_minutes, problem.activeHours.end_minutes
    before_edges = [(ids[e.beforeId], ids[e.afterId], e.gapMinutes) for e in problem.before]
    before_pair = {(u, v): max(g, 0) for u, v, g in before_edges}
    old_pos: dict[str, tuple[int, int]] = {}
    for sid, stop in (old or {}).items():
        prev = local_start(stop.start)
        old_pos[sid] = ((prev.date() - dates[0]).days, prev.hour * 60 + prev.minute)

    by_day: dict[int, list[int]] = {}
    for i, d in day_val.items():
        by_day.setdefault(d, []).append(i)

    updated = dict(start_val)
    for d in sorted(by_day):
        order = sorted(by_day[d], key=lambda i: (updated[i], activities[i].id))
        k = len(order)
        if k == 0:
            continue

        orig_lo: list[int] = []
        orig_hi: list[int] = []
        for i in order:
            a = activities[i]
            z = updated[i]
            kept_existing = old_pos.get(a.id) == (d, z)
            is_fixed = a.fixedStart is not None or a.id in pinned or kept_existing
            if is_fixed or z < open_at or z + a.durationMinutes > close_at:
                orig_lo.append(z)
                orig_hi.append(z)
                continue
            matching = [
                (minutes(w.start), minutes(w.end))
                for w in a.windows
                if w.date == dates[d] and minutes(w.start) <= z and z + a.durationMinutes <= minutes(w.end)
            ]
            if not matching:
                orig_lo.append(z)
                orig_hi.append(z)
                continue
            w_lo, w_hi = max(matching, key=lambda pair: pair[1] - pair[0])
            lo_i = min(z, max(w_lo, open_at))
            hi_i = max(z, min(w_hi - a.durationMinutes, close_at - a.durationMinutes))
            orig_lo.append(lo_i)
            orig_hi.append(hi_i)

        if problem.startsFromHotel:
            hotel_out, hotel_back = _hotel_minutes(problem)
            first, last = activities[order[0]], activities[order[-1]]
            z_first, z_last = updated[order[0]], updated[order[-1]]
            earliest = open_at + hotel_out.get(first.id, problem.travelMinutes)
            latest = close_at - hotel_back.get(last.id, problem.travelMinutes) - last.durationMinutes
            orig_lo[0] = min(z_first, max(orig_lo[0], earliest))
            orig_hi[-1] = max(z_last, min(orig_hi[-1], latest))

        req_gap = [
            max(travel_gap(activities[order[p]].id, activities[order[p + 1]].id),
                before_pair.get((order[p], order[p + 1]), 0))
            for p in range(k - 1)
        ]

        lo = list(orig_lo)
        hi = list(orig_hi)
        for p in range(1, k):
            lo[p] = max(lo[p], lo[p - 1] + activities[order[p - 1]].durationMinutes + req_gap[p - 1])
        for p in range(k - 2, -1, -1):
            hi[p] = min(hi[p], hi[p + 1] - activities[order[p]].durationMinutes - req_gap[p])

        cand = dict(updated)
        p = 0
        while p < k:
            if lo[p] >= hi[p]:
                cand[order[p]] = updated[order[p]]
                p += 1
                continue
            seg_a = p
            while p < k and lo[p] < hi[p]:
                p += 1
            seg_b = p - 1
            m = seg_b - seg_a + 1

            # Minimum tail span required from each position pos in [seg_a..seg_b] to reach seg_b's start.
            tail_min = [0] * m
            for idx in range(m - 2, -1, -1):
                pos = seg_a + idx
                tail_min[idx] = activities[order[pos]].durationMinutes + req_gap[pos] + tail_min[idx + 1]

            w_lead = 0.5 if seg_a == 0 else 1.0
            w_trail = 0.5 if seg_b == k - 1 else 1.0
            total_slack = max(0, hi[seg_b] - (lo[seg_a] + tail_min[0]))
            snap = 15 if total_slack >= 30 else 5

            for idx in range(m):
                pos = seg_a + idx
                if idx == 0:
                    min_s = lo[pos]
                    rem_weight = w_lead + (m - 1) * 1.0 + w_trail
                    cur_w = w_lead
                    cap = 60 if seg_a == 0 else 90
                else:
                    prev_i = order[pos - 1]
                    min_s = max(lo[pos], cand[prev_i] + activities[prev_i].durationMinutes + req_gap[pos - 1])
                    rem_weight = (m - idx) * 1.0 + w_trail
                    cur_w = 1.0
                    cap = 90
                max_s = hi[pos]
                rem_slack = max(0, hi[seg_b] - (min_s + tail_min[idx]))
                extra = min(cap, round(rem_slack * cur_w / rem_weight)) if rem_weight > 0 else 0
                cand[order[pos]] = _snap_in_range(min_s + extra, min_s, max_s, snap)

        # Verify every hard constraint on this day (and any connected before-edge) before committing.
        valid = all(orig_lo[pos] <= cand[order[pos]] <= orig_hi[pos] for pos in range(k))
        if valid:
            for a_pos in range(k):
                for b_pos in range(a_pos + 1, k):
                    u, v = order[a_pos], order[b_pos]
                    if cand[u] + activities[u].durationMinutes + travel_gap(activities[u].id, activities[v].id) > cand[v]:
                        valid = False
                        break
                if not valid:
                    break
        if valid:
            for u, v, g in before_edges:
                if u in cand and v in cand and (day_val[u] == d or day_val[v] == d):
                    if day_val[u] * 1440 + cand[u] + activities[u].durationMinutes + g > day_val[v] * 1440 + cand[v]:
                        valid = False
                        break
        if valid:
            updated = cand
    return updated


def solve(trip: Trip, problem: PlanningConstraints, *, pinned: dict[str, tuple[str, str]] | None = None,
          preserve_all: bool = False, timeout_ms: int = 5000) -> tuple[list[Stop], list[str]]:
    dates = trip_dates(trip)
    pinned = pinned or {}
    activities = problem.activities
    leg_map = {(leg.fromId, leg.toId): leg for leg in problem.travelLegs}

    def travel_gap(from_id: str, to_id: str) -> int:
        leg = leg_map.get((from_id, to_id))
        return leg.bufferedMinutes if leg is not None else problem.travelMinutes

    ctx = z3.Context()
    selected = [z3.Bool(f'visit_{i}', ctx=ctx) for i in range(len(activities))]
    day = [z3.Int(f'day_{i}', ctx=ctx) for i in range(len(activities))]
    start = [z3.Int(f'start_{i}', ctx=ctx) for i in range(len(activities))]
    hard: list[tuple[object, str, dict]] = []
    # Anchor supremacy: a must-do may break a group preference (hours, budget, pace),
    # if there is no way around it. These track each break so the optimizer can minimize them before anything else.
    hour_breaks: list[tuple[int, object]] = []      # (activity index, minutes outside active hours)
    budget_breaks: list[tuple[date, object]] = []   # (day, cents over budget)
    pace_breaks: list[tuple[date, object, object]] = []  # (day, extra places, count)

    def must_do(a) -> bool:
        return bool(a.anchorIndices) or a.fixedStart is not None

    def require(expression, explanation, **info):
        hard.append((expression, explanation, info))

    old = {s.id: s for s in trip.stops if not travel.is_auto_transit(s)}
    ids = {a.id: i for i, a in enumerate(activities)}
    if any(key not in ids for key in pinned):
        raise PlanningError(['An edited event is missing from the saved planning constraints. Generate a new plan first.'])
    for i, a in enumerate(activities):
        visit, d, s = selected[i], day[i], start[i]
        require(z3.And(d >= 0, d < len(dates), s >= 0, s < 1440), f'Valid trip date/time for "{a.title}".',
                type='valid', activity=a.id)
        if a.required or a.fixedStart is not None or (preserve_all and a.id in old) or a.id in pinned:
            require(visit, f'Required visit: {a.title}.', type='required', activity=a.id)
        allowed = [z3.And(d == (w.date - dates[0]).days,
                          s >= minutes(w.start), s + a.durationMinutes <= minutes(w.end)) for w in a.windows]
        require(z3.Implies(visit, z3.Or(*allowed)), f'Opening/visit windows for "{a.title}".',
                type='window', activity=a.id)
        open_at, close_at = problem.activeHours.start_minutes, problem.activeHours.end_minutes
        if must_do(a) or a.id in pinned:
            early = z3.If(s < open_at, open_at - s, 0)
            late = z3.If(s + a.durationMinutes > close_at, s + a.durationMinutes - close_at, 0)
            hour_breaks.append((i, z3.If(visit, early + late, 0)))
        else:
            require(z3.Implies(visit, z3.And(s >= open_at, s + a.durationMinutes <= close_at)),
                    f'Active hours for "{a.title}" ({problem.activeHours.label()}).',
                    type='hours', activity=a.id)
        fixed = a.fixedStart
        if a.id in pinned:
            pstart, pend = map(local_start, pinned[a.id])
            if int((pend - pstart).total_seconds() // 60) != a.durationMinutes:
                raise PlanningError([f'The edited duration for "{a.title}" does not match its activity duration.'])
            if fixed and fixed != pstart:
                raise PlanningError([f'"{a.title}" has a fixed appointment and cannot be moved.'])
            fixed = pstart
        if fixed:
            require(z3.Implies(visit, z3.And(d == (fixed.date() - dates[0]).days,
                                            s == fixed.hour * 60 + fixed.minute)),
                    f'Fixed appointment: {a.title} at {fixed.isoformat(timespec="minutes")}.',
                    type='fixed', activity=a.id)

    for i, a in enumerate(activities):
        for j in range(i + 1, len(activities)):
            b = activities[j]
            gap_ab = travel_gap(a.id, b.id)
            gap_ba = travel_gap(b.id, a.id)
            gap_label = f'{gap_ab} min' if gap_ab == gap_ba else f'{gap_ab}/{gap_ba} min'
            require(z3.Implies(z3.And(selected[i], selected[j], day[i] == day[j]),
                               z3.Or(start[i] + a.durationMinutes + gap_ab <= start[j],
                                     start[j] + b.durationMinutes + gap_ba <= start[i])),
                    f'No overlap + {gap_label} travel: {a.title} / {b.title}.',
                    type='overlap', activities=[a.id, b.id])
    for d, dt in enumerate(dates):
        on_day = [z3.And(selected[i], day[i] == d) for i in range(len(activities))]
        count = z3.Sum([z3.If(x, 1, 0) for x in on_day])
        extra = z3.Int(f'extra_places_{d}', ctx=ctx)
        must_dos_today = z3.Sum([z3.If(x, 1, 0) for x, a in zip(on_day, activities) if must_do(a)] or [z3.IntVal(0, ctx)])
        require(z3.And(count >= problem.minActivitiesPerDay, extra >= 0, extra <= must_dos_today,
                       count <= problem.maxActivitiesPerDay + extra),
                f'{dt}: {problem.minActivitiesPerDay}–{problem.maxActivitiesPerDay} activities required.',
                type='daily_count', date=str(dt))
        pace_breaks.append((dt, extra, count))
        if problem.dailyBudgetCents is not None:
            cost = z3.Sum([z3.If(x, a.costCents, 0) for x, a in zip(on_day, activities)])
            over = z3.Int(f'over_budget_{d}', ctx=ctx)
            must_do_cost = z3.Sum([z3.If(x, a.costCents, 0) for x, a in zip(on_day, activities) if must_do(a)]
                                  or [z3.IntVal(0, ctx)])
            needed = z3.If(must_do_cost > problem.dailyBudgetCents, must_do_cost - problem.dailyBudgetCents, 0)
            require(z3.And(over >= 0, over <= needed, cost <= problem.dailyBudgetCents + over),
                    f'{dt}: daily activity budget USD {problem.dailyBudgetCents / 100:.2f}/person.',
                    type='budget', date=str(dt))
            budget_breaks.append((dt, over))
    if problem.startsFromHotel:
        hotel_out, hotel_back = _hotel_minutes(problem)
        open_at, close_at = problem.activeHours.start_minutes, problem.activeHours.end_minutes
        for i, a in enumerate(activities):
            if must_do(a) or a.id in pinned:
                continue
            out = hotel_out.get(a.id, problem.travelMinutes)
            back = hotel_back.get(a.id, problem.travelMinutes)
            others = [j for j in range(len(activities)) if j != i]
            earlier = [z3.And(selected[j], day[j] == day[i], start[j] < start[i]) for j in others]
            later = [z3.And(selected[j], day[j] == day[i], start[j] > start[i]) for j in others]
            require(z3.Implies(selected[i], z3.Or(start[i] >= open_at + out, *earlier)),
                    f'Travel from the hotel to "{a.title}" (~{out} min) after {problem.activeHours.start}.',
                    type='hotel', activity=a.id)
            end_label = f'{problem.activeHours.end} (next day)' if problem.activeHours.ends_next_day else problem.activeHours.end
            require(z3.Implies(selected[i], z3.Or(start[i] + a.durationMinutes + back <= close_at, *later)),
                    f'Travel from "{a.title}" back to the hotel (~{back} min) before {end_label}.',
                    type='hotel', activity=a.id)
    for anchor_index, name in enumerate(trip.anchors):
        require(z3.Or(*[selected[i] for i, a in enumerate(activities) if anchor_index in a.anchorIndices]),
                f'Must-do visit: {name}.', type='anchor', index=anchor_index)
    for edge in problem.before:
        i, j = ids[edge.beforeId], ids[edge.afterId]
        require(z3.Implies(z3.And(selected[i], selected[j]),
                           day[i] * 1440 + start[i] + activities[i].durationMinutes + edge.gapMinutes
                           <= day[j] * 1440 + start[j]),
                f'Visit {activities[i].title} before {activities[j].title}.',
                type='order', before=edge.beforeId, after=edge.afterId)

    checker = z3.Solver(ctx=ctx)
    checker.set(timeout=timeout_ms)
    for i, (expr, *_) in enumerate(hard):
        checker.assert_and_track(expr, z3.Bool(f'constraint_{i}', ctx=ctx))
    status = checker.check()
    if status == z3.unsat:
        indices = [int(str(label).removeprefix('constraint_')) for label in checker.unsat_core()]
        core_types = {hard[i][2].get('type') for i in indices}
        if problem.minActivitiesPerDay > 0 and 'daily_count' in core_types and core_types <= SCHEDULING_TYPES:
            relaxed = problem.model_copy(update={'minActivitiesPerDay': 0})
            stops, warnings = solve(trip, relaxed, pinned=pinned, preserve_all=preserve_all, timeout_ms=timeout_ms)
            planned = {s.start[:10] for s in stops}
            empty = [str(dt) for dt in dates if str(dt) not in planned]
            if empty:
                warnings.append(tag(f'Nothing is planned on {", ".join(empty)} yet. Ask the planner to add something '
                                    'for those days.', MUST_KNOW))
            return stops, list(dict.fromkeys(warnings))
        raise PlanningError([hard[i][1] for i in indices][:12], details=[hard[i][2] for i in indices][:12])
    if status != z3.sat:
        raise PlanningError(['The solver reached its time limit. Try fewer candidates or a shorter trip.'], timeout=True)

    model = checker.model()
    optimizer = z3.Optimize(ctx=ctx)
    optimizer.set(timeout=timeout_ms)
    optimizer.add(*[expr for expr, *_ in hard])
    breaks = ([z3.If(m > 0, 1, 0) for _, m in hour_breaks] + [z3.If(o > 0, 1, 0) for _, o in budget_breaks]
              + [z3.If(e > 0, 1, 0) for _, e, _ in pace_breaks])
    if breaks:
        optimizer.minimize(z3.Sum(breaks))
    for terms in ([o for _, o in budget_breaks], [m for _, m in hour_breaks], [e for _, e, _ in pace_breaks]):
        if terms:
            optimizer.minimize(z3.Sum(terms))
    old_day_shifts = []
    old_movement = []
    if old:
        for i, a in enumerate(activities):
            if a.id in old:
                previous = local_start(old[a.id].start)
                prev_day = (previous.date() - dates[0]).days
                offset = prev_day * 1440 + previous.hour * 60 + previous.minute
                delta = day[i] * 1440 + start[i] - offset
                old_day_shifts.append(z3.If(z3.And(selected[i], day[i] != prev_day), 1, 0))
                old_movement.append(z3.If(selected[i], z3.If(delta >= 0, delta, -delta), 0))
    if preserve_all and old_movement:
        optimizer.minimize(z3.Sum(old_movement))
    optimizer.maximize(z3.Sum([z3.If(selected[i], a.preferenceScore, 0) for i, a in enumerate(activities)]))
    if not preserve_all and old:
        if old_day_shifts:
            optimizer.minimize(z3.Sum(old_day_shifts))
        if old_movement:
            optimizer.minimize(z3.Sum(old_movement))
    if leg_map:
        # Minimize total daily span to cluster nearby places and reduce travel/idle gaps.
        day_spans = []
        for d in range(len(dates)):
            d_min = z3.Int(f'day_min_{d}', ctx=ctx)
            d_max = z3.Int(f'day_max_{d}', ctx=ctx)
            span = z3.Int(f'day_span_{d}', ctx=ctx)
            optimizer.add(d_min >= 0, d_min <= 1440, d_max >= 0, d_max <= 1440, span >= 0, span >= d_max - d_min)
            for i, a in enumerate(activities):
                on_d = z3.And(selected[i], day[i] == d)
                optimizer.add(z3.Implies(on_d, d_min <= start[i]))
                optimizer.add(z3.Implies(on_d, d_max >= start[i] + a.durationMinutes))
            day_spans.append(span)
        optimizer.minimize(z3.Sum(day_spans))
    optimizer.minimize(z3.Sum([z3.If(selected[i], day[i] * 1440 + start[i], 0) for i in range(len(activities))]))
    warnings = [tag(ESTIMATE_NOTICE, ESTIMATE), *[tag(a, ASSUMPTION) for a in problem.assumptions]]
    if optimizer.check() == z3.sat:
        model = optimizer.model()
    else:
        warnings.append(tag('Preference optimization timed out; the returned schedule still satisfies every hard constraint.',
                            MUST_KNOW))

    for i, outside in hour_breaks:
        if model.eval(outside, model_completion=True).as_long() > 0:
            warnings.append(tag(f'"{activities[i].title}" falls outside your usual hours '
                                f'({problem.activeHours.label()}) because it is a must-do.', MUST_KNOW))
    for dt, over in budget_breaks:
        cents = model.eval(over, model_completion=True).as_long()
        if cents > 0:
            warnings.append(tag(f'{dt}: about USD {cents / 100:.2f} over the daily budget because of must-do visits.',
                                MUST_KNOW))
    for dt, extra, count in pace_breaks:
        if model.eval(extra, model_completion=True).as_long() > 0:
            warnings.append(tag(f'{dt}: {model.eval(count, model_completion=True).as_long()} places, more than your '
                                f'pace allows ({problem.maxActivitiesPerDay}), because of must-do visits.', MUST_KNOW))

    day_val: dict[int, int] = {}
    start_val: dict[int, int] = {}
    for i, a in enumerate(activities):
        if not z3.is_true(model.eval(selected[i])):
            continue
        day_val[i] = model.eval(day[i]).as_long()
        start_val[i] = model.eval(start[i]).as_long()

    if not preserve_all and day_val:
        start_val = _spread_schedules(dates, problem, pinned, day_val, start_val, travel_gap, old=old)

    result = []
    for i, a in enumerate(activities):
        if i not in day_val:
            continue
        d, m = day_val[i], start_val[i]
        begin = datetime.combine(dates[d], time()) + timedelta(minutes=m)
        end = begin + timedelta(minutes=a.durationMinutes)
        is_locked = bool(a.fixedStart or a.anchorIndices or (old.get(a.id) and old[a.id].locked))
        result.append(Stop(id=a.id, day=d + 1, title=a.title, start=begin.isoformat(), end=end.isoformat(),
                           place=a.place, category=a.category, locked=is_locked,
                           priceRange=f'~USD {a.costCents / 100:.2f}/person',
                           sourceUrl=a.sourceUrl,
                           notes=' '.join(filter(None, [a.notes, 'Check hours and price with the venue.'
                                                        if leg_map else
                                                        'Check hours and price with the venue. Travel time is an estimate.']))))
    result.sort(key=lambda s: (s.start, s.id))
    if not result:
        raise PlanningError(['No activities could be scheduled. Add feasible activity candidates.'])
    result, transit_warnings = travel.build_transit_stops(result, problem)
    warnings.extend(transit_warnings)
    return result, list(dict.fromkeys(warnings))
