import { Component, computed, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import {
  addDays, addMonths, differenceInCalendarDays, eachDayOfInterval, endOfMonth, endOfWeek,
  format, isSameMonth, parseISO, startOfMonth, startOfWeek,
} from 'date-fns';
import { TripStore } from '../core/trip-store';
import { RoutesService } from '../core/routes';
import { Stop } from '../core/models';
import { StopDetailsData, StopDetailsDialog } from './stop-details-dialog';
import { PlanningNotes } from './planning-notes';
import { TravelWarnings } from './travel-warnings';
import { timeOf } from '../core/time';

const CATEGORY_COLORS: Record<string, string> = {
  food: '#e07a5f', sight: '#3d5a80', activity: '#5f9a7e', transit: '#9e9e9e', lodging: '#6d597a', free: '#c9a227',
};
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

// Top-right pane: a month calendar with the trip's days highlighted and the chosen day's stops below it,
// or a Day view that lays out the chosen day's itinerary. Clicking a stop opens its details.
@Component({
  selector: 'app-calendar-panel',
  imports: [PlanningNotes, TravelWarnings],
  template: `
    @if (store.activeTrip(); as trip) {
      <div class="bar">
        <div class="seg" role="tablist" aria-label="Calendar view">
          <button [class.on]="view() === 'month'" (click)="view.set('month')">Month</button>
          <button [class.on]="view() === 'day'" (click)="view.set('day')">Day</button>
        </div>
        @if (planningWarnings().length) { <app-planning-notes [warnings]="planningWarnings()" /> }
      </div>

      @if (view() === 'month') {
        <!-- Month grid -->
        <div class="month-head">
          <span class="month-title">{{ monthLabel() }}</span>
          <span class="nav">
            <button class="icon" (click)="moveMonth(-1)" aria-label="Previous month">‹</button>
            <button class="icon" (click)="moveMonth(1)" aria-label="Next month">›</button>
          </span>
        </div>
        <div class="grid" role="grid">
          @for (w of weekdays; track w) { <div class="wd">{{ w }}</div> }
          @for (c of cells(); track c.key) {
            <button class="cell" [class.out]="c.out" [class.trip]="c.inTrip" [class.first]="c.first" [class.last]="c.last"
                    [class.sel]="c.sel" [class.today]="c.today" (click)="selectDate(c.key)"
                    [attr.aria-label]="c.key" [attr.aria-pressed]="c.sel">
              {{ c.n }}
              @if (c.dot && !c.sel) { <i class="dot"></i> }
            </button>
          }
        </div>

        <!-- Stops for the chosen day -->
        <div class="agenda">
          <div class="agenda-title">{{ dayTitle() }}</div>
          @if (!inTrip()) {
            <div class="quiet">Not part of this trip.</div>
          } @else if (!dayStops().length) {
            <div class="quiet">Nothing planned. Ask the planner to add something.</div>
          }
          @for (s of dayStops(); track s.id) {
            <button class="row" [class.changed]="changedIds().has(s.id)" [class.transit]="s.category === 'transit'"
                    (click)="store.selectedStopId.set(s.id)">
              <span class="t">{{ time(s.start) }}</span>
              <span class="tick" [style.background]="color(s)"></span>
              <span class="what">{{ s.category === 'transit' ? '🚇 ' : (s.locked ? '🔒 ' : '') }}{{ s.title }}</span>
            </button>
          }
        </div>
      } @else {
        <!-- Day view -->
        <div class="month-head">
          <span class="month-title">{{ dayTitle() }}@if (dayNumber(); as n) { <span class="sub">· Day {{ n }}</span> }</span>
          <span class="nav">
            <button class="icon" (click)="moveDay(-1)" [disabled]="!canMoveDay(-1)" aria-label="Previous day">‹</button>
            <button class="icon" (click)="moveDay(1)" [disabled]="!canMoveDay(1)" aria-label="Next day">›</button>
          </span>
        </div>
        <div class="day">
          @if (!dayStops().length) { <div class="quiet">Nothing planned for this day.</div> }
          @for (s of dayStops(); track s.id; let i = $index) {
            @if (i > 0 && s.category !== 'transit' && dayStops()[i - 1]?.category !== 'transit') {
              @if (routesSvc.legInto(s.id); as leg) {
                <div class="leg">{{ minutes(leg.seconds) }} min {{ modeWord() }}</div>
              }
            }
            <button class="item" [class.changed]="changedIds().has(s.id)" [class.transit]="s.category === 'transit'"
                    (click)="store.selectedStopId.set(s.id)">
              <span class="when"><b>{{ time(s.start) }}</b><span>{{ time(s.end) }}</span></span>
              <span class="stripe" [style.background]="color(s)"></span>
              <span class="body">
                <span class="title">{{ s.category === 'transit' ? '🚇 ' : (s.locked ? '🔒 ' : '') }}{{ s.title }}</span>
                <span class="place">
                  @if (s.transit; as tr) {
                    {{ tr.durationMinutes }} min transit@if (tr.walkMinutes) { (vs {{ tr.walkMinutes }} min walk) }@if (tr.summary) { · {{ tr.summary }} }
                  } @else {
                    {{ s.place.name }}@if (s.priceRange) { · {{ s.priceRange }} }
                  }
                </span>
              </span>
            </button>
          }
        </div>
      }

      <app-travel-warnings />
    } @else {
      <div class="empty">Select or create a trip</div>
    }`,
  styles: [`
    :host{display:flex;flex-direction:column;flex:1;min-height:0;overflow:auto;padding:12px 16px}
    .bar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}
    .month-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}
    .month-title{font:600 15px var(--serif)}
    .sub{font:400 12px var(--sans);color:var(--muted);margin-left:6px}
    .nav{display:flex;gap:2px}
    .icon{width:26px;height:26px;border:0;border-radius:6px;background:transparent;color:var(--ink-2);font-size:18px;line-height:1;cursor:pointer}
    .icon:hover:not(:disabled){background:#efeae1}
    .icon:disabled{opacity:.35;cursor:default}

    .grid{display:grid;grid-template-columns:repeat(7,1fr);row-gap:2px;text-align:center}
    .wd{font-size:11px;color:var(--muted);padding:4px 0}
    .cell{position:relative;height:30px;border:0;background:transparent;font:13px var(--sans);color:var(--ink);cursor:pointer;border-radius:6px}
    .cell:hover{background:#efeae1}
    .cell.out{color:#c3c0ba}
    .cell.trip{background:var(--accent-soft);border-radius:0;color:#7a2e18}
    .cell.trip.first{border-radius:6px 0 0 6px}
    .cell.trip.last{border-radius:0 6px 6px 0}
    .cell.trip.first.last{border-radius:6px}
    .cell.today{font-weight:700}
    .cell.sel{background:var(--accent);color:#fff;border-radius:6px;font-weight:600}
    .dot{position:absolute;left:50%;bottom:3px;width:3px;height:3px;margin-left:-1.5px;border-radius:50%;background:var(--accent)}
    .cell.trip .dot{background:#7a2e18}

    .agenda{margin-top:14px}
    .agenda-title{font-weight:600;margin-bottom:6px}
    .row{display:flex;align-items:center;gap:10px;width:100%;padding:5px 4px;border:0;border-radius:6px;background:transparent;cursor:pointer;text-align:left;font:13px var(--sans);color:var(--ink)}
    .row:hover{background:#efeae1}
    .t{width:64px;color:var(--muted);font-variant-numeric:tabular-nums}
    .tick{width:3px;height:16px;border-radius:2px;background:var(--accent)}
    .what{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

    .day{display:flex;flex-direction:column;gap:6px}
    .item{display:flex;align-items:stretch;gap:10px;width:100%;padding:8px;border:1px solid var(--line);border-radius:10px;background:var(--card);cursor:pointer;text-align:left;font:13px var(--sans);color:var(--ink)}
    .item.transit{border-style:dashed;background:var(--surface)}
    .row.transit{color:var(--ink-2)}
    .item:hover{border-color:#cfc7b9}
    .when{display:flex;flex-direction:column;width:64px;font-variant-numeric:tabular-nums}
    .when span{font-size:11px;color:var(--muted)}
    .stripe{width:4px;border-radius:2px}
    .body{flex:1;min-width:0;display:flex;flex-direction:column}
    .title{font-weight:600}
    .place{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .leg{font-size:11px;color:var(--muted);padding-left:82px}

    .changed{outline:2px dashed var(--accent);outline-offset:-2px}
    .quiet{color:var(--muted);font-size:13px;padding:4px}
    app-travel-warnings{display:block;margin-top:12px}
    .empty{padding:24px;color:var(--muted)}`],
})
export class CalendarPanel {
  store = inject(TripStore);
  routesSvc = inject(RoutesService);
  private dialog = inject(MatDialog);
  private detailsDialog: MatDialogRef<StopDetailsDialog> | null = null;

  readonly weekdays = WEEKDAYS;
  readonly time = timeOf;
  view = signal<'month' | 'day'>('month');
  viewMonth = signal<Date>(startOfMonth(new Date()));

  planningWarnings = computed(() => {
    const warnings = this.store.activeTrip()?.details['plannerWarnings'];
    return Array.isArray(warnings) ? warnings.filter((w): w is string => typeof w === 'string') : [];
  });

  // Changes when a different trip opens or its dates move
  private tripKey = computed(() => { const t = this.store.activeTrip(); return t ? `${t.id}|${t.startDate}|${t.endDate}` : ''; });

  // Month grid cells with trip range and selection flags
  cells = computed(() => {
    const m = this.viewMonth(), t = this.store.activeTrip(), sel = this.store.selectedDate();
    const withStops = new Set(this.store.stops().map(s => s.start.slice(0, 10)));
    const today = format(new Date(), 'yyyy-MM-dd');
    const days = eachDayOfInterval({
      start: startOfWeek(startOfMonth(m), { weekStartsOn: 1 }),
      end: endOfWeek(endOfMonth(m), { weekStartsOn: 1 }),
    });
    return days.map(d => {
      const key = format(d, 'yyyy-MM-dd');
      const inTrip = !!t && key >= t.startDate && key <= t.endDate;
      return { key, n: d.getDate(), out: !isSameMonth(d, m), inTrip,
               first: inTrip && key === t!.startDate, last: inTrip && key === t!.endDate,
               sel: key === sel, today: key === today, dot: withStops.has(key) };
    });
  });

  monthLabel = computed(() => format(this.viewMonth(), 'MMMM yyyy'));
  dayTitle = computed(() => { const d = this.store.selectedDate(); return d ? format(parseISO(d), 'EEEE d') : ''; });

  inTrip = computed(() => {
    const t = this.store.activeTrip(), d = this.store.selectedDate();
    return !!t && !!d && d >= t.startDate && d <= t.endDate;
  });

  dayNumber = computed(() => {
    const t = this.store.activeTrip(), d = this.store.selectedDate();
    return t && d && this.inTrip() ? differenceInCalendarDays(parseISO(d), parseISO(t.startDate)) + 1 : null;
  });

  // Stops on the chosen day, in time order
  dayStops = computed(() => {
    const d = this.store.selectedDate();
    return d ? this.store.stops().filter(s => s.start.slice(0, 10) === d).sort((a, b) => a.start.localeCompare(b.start)) : [];
  });

  // Stops the pending proposal moves or adds, outlined in both views
  changedIds = computed(() => {
    const p = this.store.preview(), t = this.store.activeTrip();
    if (!p || !t) return new Set<string>();
    const before = new Map(t.stops.map(s => [s.id, s]));
    return new Set(p.stops.filter(s => { const b = before.get(s.id); return !b || b.start !== s.start || b.end !== s.end; }).map(s => s.id));
  });

  modeWord = computed(() => ({ WALK: 'walk', DRIVE: 'drive', BICYCLE: 'ride' } as const)[this.routesSvc.mode()]);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.detailsDialog?.close());

    // When a trip is opened, it picks its first day and shows that month
    effect(() => {
      this.tripKey();
      untracked(() => {
        const t = this.store.activeTrip();
        if (!t) return;
        const sel = this.store.selectedDate();
        const date = sel && sel >= t.startDate && sel <= t.endDate ? sel : t.startDate;
        this.store.selectedDate.set(date);
        this.viewMonth.set(startOfMonth(parseISO(date)));
      });
    });

    // A stop selected on the map or list view opens its details and jumps the calendar to its day
    effect(() => {
      const s = this.store.selectedStop();
      const trip = this.store.activeTrip();
      untracked(() => {
        if (s) this.selectDate(s.start.slice(0, 10));
        if (!s || !trip) { this.detailsDialog?.close(); return; }
        const current = this.detailsDialog?.componentInstance.data;
        if (current?.tripId === trip.id && current.stop.id === s.id) return;
        this.detailsDialog?.close();
        const ref = this.dialog.open<StopDetailsDialog, StopDetailsData>(StopDetailsDialog, {
          data: { tripId: trip.id, startDate: trip.startDate, endDate: trip.endDate, stop: s },
          width: '560px', maxWidth: 'calc(100vw - 32px)', maxHeight: '90vh', autoFocus: 'dialog',
        });
        this.detailsDialog = ref;
        ref.afterClosed().subscribe(() => {
          if (this.detailsDialog !== ref) return;
          this.detailsDialog = null;
          if (this.store.activeTripId() === trip.id && this.store.selectedStopId() === s.id) this.store.selectedStopId.set(null);
        });
      });
    });
  }

  selectDate(key: string) {
    this.store.selectedDate.set(key);
    const d = parseISO(key);
    if (!isSameMonth(d, this.viewMonth())) this.viewMonth.set(startOfMonth(d));
  }

  moveMonth(step: number) { this.viewMonth.update(m => addMonths(m, step)); }

  // Day view arrows stay within the trip
  canMoveDay(step: number): boolean {
    const t = this.store.activeTrip(), d = this.store.selectedDate();
    if (!t || !d) return false;
    const next = format(addDays(parseISO(d), step), 'yyyy-MM-dd');
    return next >= t.startDate && next <= t.endDate;
  }

  moveDay(step: number) {
    const d = this.store.selectedDate();
    if (d && this.canMoveDay(step)) this.selectDate(format(addDays(parseISO(d), step), 'yyyy-MM-dd'));
  }

  color(s: Stop) { return CATEGORY_COLORS[s.category] ?? '#3d5a80'; }
  minutes(seconds: number) { return Math.max(1, Math.round(seconds / 60)); }
}
