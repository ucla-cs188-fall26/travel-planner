import { Component, DestroyRef, ElementRef, afterNextRender, computed, effect, inject, signal, untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { addDays, differenceInCalendarDays, format, isSameMonth, parseISO } from 'date-fns';
import { TripStore } from '../core/trip-store';
import { RoutesService } from '../core/routes';
import { Stop } from '../core/models';
import { activeHoursRange, timeOf } from '../core/time';
import { Router, RouterLink } from '@angular/router';

const HOUR = 56;     
const GUTTER = 56;
const COL_MIN = 150;
const CATEGORY_COLORS: Record<string, string> = {
  food: '#e07a5f', sight: '#3d5a80', activity: '#5f9a7e', transit: '#9e9e9e', lodging: '#6d597a', free: '#c9a227',
};
const MODE_WORD = { WALK: 'walk', DRIVE: 'drive', BICYCLE: 'ride' } as const;

// Minutes since midnight
const mins = (iso: string) => Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));

interface Block { stop: Stop; top: number; height: number; lane: number; lanes: number; color: string; }
interface Leg { top: number; height: number; label: string; tight: boolean; }
interface DayCol { key: string; date: Date; dayNum: number; today: boolean; blocks: Block[]; legs: Leg[]; }

// Side-by-side lanes for stops that overlap
function layout(stops: Stop[]) {
  const out: { s: Stop; lane: number; lanes: number }[] = [];
  let cluster: typeof out = [], laneEnds: number[] = [], clusterEnd = -1;
  const flush = () => { cluster.forEach(c => c.lanes = laneEnds.length); out.push(...cluster); cluster = []; laneEnds = []; clusterEnd = -1; };
  for (const s of stops) {
    const a = mins(s.start), b = mins(s.end);
    if (cluster.length && a >= clusterEnd) flush();
    let lane = laneEnds.findIndex(e => e <= a);
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(b); } else laneEnds[lane] = b;
    cluster.push({ s, lane, lanes: 0 });
    clusterEnd = Math.max(clusterEnd, b);
  }
  flush();
  return out;
}

// Week-style schedule with travel blocks for stops and travel time in between blocks
@Component({
  selector: 'app-schedule-page',
  imports: [RouterLink, MatButtonModule, MatIconModule, MatTooltipModule],
  template: `
    @if (store.activeTrip(); as trip) {
      <header class="bar">
        <div>
          <h1>{{ trip.name }}</h1>
          <span class="range">{{ rangeLabel() }}</span>
        </div>
        @if (tripDays().length > count()) {
          <div class="nav">
            <button mat-stroked-button (click)="jumpHome()">{{ homeLabel() }}</button>
            <button mat-icon-button (click)="page(-1)" [disabled]="offset() === 0" aria-label="Previous days"><mat-icon>chevron_left</mat-icon></button>
            <button mat-icon-button (click)="page(1)" [disabled]="!canNext()" aria-label="Next days"><mat-icon>chevron_right</mat-icon></button>
          </div>
        }
      </header>

      @if (!store.stops().length) {
        <div class="empty">
          <p>This trip has no stops yet.</p>
          <a mat-flat-button routerLink="/planner">Plan it in the chat</a>
        </div>
      } @else {
        <div class="cal" [style.--cols]="visible().length" [style.--hour.px]="HOUR">
          <div class="heads">
            <div></div>
            @for (d of visible(); track d.key) {
              <div class="dh" [class.today]="d.today">
                <span class="dow">{{ dow(d.date) }}</span>
                <span class="dnum">{{ d.date.getDate() }}</span>
                <span class="dday">Day {{ d.dayNum }}</span>
              </div>
            }
          </div>

          <div class="scroll">
            <div class="grid" [style.height.px]="gridHeight()">
              <div class="hours">
                @for (h of hourLabels(); track h.h) { <span [style.top.px]="h.top">{{ h.label }}</span> }
              </div>

              @for (d of visible(); track d.key) {
                <div class="col" [class.today]="d.today">
                  @if (offHours(); as o) {
                    @if (o.before > 0) { <div class="off" [style.top.px]="0" [style.height.px]="o.before"></div> }
                    @if (o.after > 0) { <div class="off" [style.top.px]="o.afterTop" [style.height.px]="o.after"></div> }
                  }
                  @for (l of d.legs; track $index) {
                    <div class="leg" [class.tight]="l.tight" [style.top.px]="l.top" [style.height.px]="l.height"
                         [attr.title]="l.tight ? 'Not enough time to get there' : null">
                      @if (l.height >= 18) { <span>{{ l.label }}</span> }
                    </div>
                  }

                  @for (b of d.blocks; track b.stop.id) {
                    <button class="block" [class.short]="b.height < 44" [class.transit]="b.stop.category === 'transit'"
                            (click)="showInPlanner(b.stop)"
                            [style.top.px]="b.top" [style.height.px]="b.height" [style.--c]="b.color"
                            [style.left]="'calc(' + (b.lane * 100 / b.lanes) + '% + 3px)'"
                            [style.width]="'calc(' + (100 / b.lanes) + '% - 6px)'"
                            [matTooltip]="b.stop.title + ', ' + time(b.stop.start) + ' – ' + time(b.stop.end)"
                        >
                      <span class="bt">
                        @if (b.stop.category === 'transit') { <mat-icon aria-label="Public transit">directions_transit</mat-icon> }
                        @else if (b.stop.locked) { <mat-icon aria-label="Locked">lock</mat-icon> }
                        {{ b.stop.title }}
                      </span>
                      <span class="bm">{{ time(b.stop.start) }} – {{ time(b.stop.end) }}</span>
                      @if (b.height >= 64) { <span class="bp">{{ b.stop.transit?.summary ?? b.stop.place.name }}</span> }
                    </button>
                  }

                  @if (d.today && nowTop() !== null) { <div class="now" [style.top.px]="nowTop()"></div> }
                </div>
              }
            </div>
          </div>
        </div>
      }
    } @else {
      <div class="empty"><p>Pick a trip from the sidebar to see its schedule.</p></div>
    }`,
  styles: [`
    :host{display:flex;flex-direction:column;height:100%;min-height:0;padding:20px 28px 16px;box-sizing:border-box}
    .bar{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin-bottom:14px}
    h1{margin:0;font:600 24px/1.2 var(--serif);color:var(--ink)}
    .range{display:block;margin-top:2px;font-size:13px;color:var(--muted)}
    .nav{display:flex;align-items:center;gap:4px}

    .cal{flex:1;min-height:0;display:flex;flex-direction:column;border:1px solid var(--line);border-radius:12px;background:var(--card);overflow:hidden}
    .heads,.grid{display:grid;grid-template-columns:${GUTTER}px repeat(var(--cols),minmax(0,1fr))}
    .heads{border-bottom:1px solid var(--line);overflow:hidden;scrollbar-gutter:stable}
    .dh{display:flex;flex-direction:column;align-items:center;padding:10px 0 8px;border-left:1px solid var(--line-soft)}
    .dow{font-size:11px;color:var(--muted)}
    .dnum{display:grid;place-items:center;width:36px;height:36px;margin:2px 0;border-radius:50%;font:500 21px/1 var(--serif);color:var(--ink)}
    .dday{font-size:11px;color:var(--muted)}
    .dh.today .dow{color:var(--accent)}
    .dh.today .dnum{background:var(--accent);color:#fff}

    .scroll{flex:1;min-height:0;overflow-y:auto;scrollbar-gutter:stable}
    .grid{position:relative}
    .hours{position:relative}
    .hours span{position:absolute;right:8px;transform:translateY(-50%);font-size:11px;color:var(--muted);white-space:nowrap}
    .col{position:relative;border-left:1px solid var(--line-soft);
         background-image:repeating-linear-gradient(to bottom,var(--line-soft) 0 1px,transparent 1px var(--hour))}
    .col.today{background-color:var(--accent-faint)}

    .block{position:absolute;z-index:1;display:flex;flex-direction:column;gap:1px;box-sizing:border-box;padding:4px 8px;overflow:hidden;
           border:0;border-left:3px solid var(--c);border-radius:6px;background:color-mix(in srgb,var(--c) 13%,#fff);
           color:var(--ink);font:12px/1.3 var(--sans);text-align:left;cursor:pointer}
    .block:hover{background:color-mix(in srgb,var(--c) 21%,#fff)}
    .block:focus-visible{outline:2px solid var(--navy);outline-offset:1px}
    .block.short{flex-direction:row;align-items:center;gap:6px;padding:2px 8px}
    .block.transit{border-left-style:dashed}
    .bt{display:flex;align-items:center;gap:3px;min-width:0;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .bt mat-icon{flex-shrink:0;width:13px;height:13px;font-size:13px}
    .bm,.bp{color:var(--ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

    .leg{position:absolute;left:50%;width:0;display:flex;align-items:center;justify-content:center;border-left:1.5px dashed #b9b2a6}
    .leg span{white-space:nowrap;padding:1px 7px;border:1px solid var(--line);border-radius:999px;background:var(--surface);font-size:11px;color:var(--ink-2)}
    .leg.tight{border-left-color:var(--warn)}
    .leg.tight span{color:var(--warn);background:var(--warn-soft);border-color:#ecd3a5}

    .now{position:absolute;left:0;right:0;z-index:2;height:2px;background:var(--accent)}
    .now::before{content:'';position:absolute;left:-5px;top:-4px;width:10px;height:10px;border-radius:50%;background:var(--accent)}

    .empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;color:var(--muted)}
    .empty p{margin:0;font-size:14px}
    .off{position:absolute;left:0;right:0;background:repeating-linear-gradient(135deg,transparent 0 6px,rgba(29,35,41,.04) 6px 12px)}`],
})
export class SchedulePage {
    store = inject(TripStore);
    private routesSvc = inject(RoutesService);
    private router = inject(Router);
    private host = inject<ElementRef<HTMLElement>>(ElementRef);
    readonly HOUR = HOUR;
    readonly time = timeOf;

    private width = signal(1000);
    private now = signal(new Date());
    offset = signal(0);

    // Every date in the trip
    tripDays = computed(() => {
        const t = this.store.activeTrip();
        if (!t?.startDate) return [];
        const n = differenceInCalendarDays(parseISO(t.endDate), parseISO(t.startDate)) + 1;
        return Array.from({ length: Math.max(n, 1) }, (_, i) => addDays(parseISO(t.startDate), i));
    });

    // calculate how many day columns fit the page
    count = computed(() => Math.max(1, Math.min(7, this.tripDays().length, Math.floor((this.width() - GUTTER) / COL_MIN))));
    canNext = computed(() => this.offset() + this.count() < this.tripDays().length);

    // Hours showing the group's active hours or trip stops low and high limit
    private hours = computed(() => {
    const active = this.store.groupPrefs()?.merged.activeHours;
    const range = active ? activeHoursRange(active) : null;
    const stops = this.store.stops();
    let from = range ? Math.floor(range.start / 60) : 8;
    let to = range ? Math.min(24, Math.ceil(range.end / 60)) : 20;
    if (stops.length) {
        from = Math.min(from, Math.floor(Math.min(...stops.map(s => mins(s.start))) / 60));
        to = Math.max(to, Math.ceil(Math.max(...stops.map(s => mins(s.end))) / 60));
    }
    return { from: Math.max(0, from), to: Math.min(24, Math.max(to, from + 1)) };
    });

    // Grey shaded out areas for time outside the group's active hours
    offHours = computed(() => {
        const active = this.store.groupPrefs()?.merged.activeHours;
        const range = active ? activeHoursRange(active) : null;
        if (!range) return null;
        const { from, to } = this.hours();
        const top = Math.max(0, (range.start - from * 60) / 60 * HOUR);
        const dayEnd = Math.min(1440, range.end);
        const bottom = Math.max(0, (dayEnd - from * 60) / 60 * HOUR);
        const height = (to - from) * HOUR;
        return { before: top, afterTop: Math.min(bottom, height), after: Math.max(0, height - bottom) };
    });

    gridHeight = computed(() => (this.hours().to - this.hours().from) * HOUR);

    hourLabels = computed(() => {
        const { from, to } = this.hours();
        return Array.from({ length: to - from - 1 }, (_, i) => {
            const h = from + i + 1;
            return { h, top: (i + 1) * HOUR, label: `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}` };
        });
    });

    // Visible day columns with positioned stop blocks and travel legs
    visible = computed<DayCol[]>(() => {
        const t = this.store.activeTrip();
        if (!t) return [];
        const { from } = this.hours();
        const px = (m: number) => (m - from * 60) / 60 * HOUR;
        const today = format(this.now(), 'yyyy-MM-dd');
        const mode = MODE_WORD[this.routesSvc.mode()];

        return this.tripDays().slice(this.offset(), this.offset() + this.count()).map(date => {
            const key = format(date, 'yyyy-MM-dd');
            const stops = this.store.stops().filter(s => s.start.slice(0, 10) === key).sort((a, b) => a.start.localeCompare(b.start));

            const blocks = layout(stops).map(({ s, lane, lanes }) => {
            const top = px(mins(s.start));
            return { stop: s, top, height: Math.max(22, px(mins(s.end)) - top), lane, lanes, color: CATEGORY_COLORS[s.category] ?? '#3d5a80' };
            });

            // Travel time in the gap before each stop; colored amber when it's longer than the gap between stops
            const legs: Leg[] = [];
            for (let i = 1; i < stops.length; i++) {
            if (stops[i].category === 'transit' || stops[i - 1].category === 'transit') continue;
            const leg = this.routesSvc.legInto(stops[i].id);
            const a = mins(stops[i - 1].end), b = mins(stops[i].start);
            if (!leg || b <= a) continue;
            const travel = Math.max(1, Math.round(leg.seconds / 60));
            legs.push({ top: px(a), height: px(b) - px(a), label: `${travel} min ${mode}`, tight: travel > b - a });
            }

            return { key, date, dayNum: differenceInCalendarDays(date, parseISO(t.startDate)) + 1, today: key === today, blocks, legs };
        });
    });

    // Position of the current time line, or null when outside the shown hours
    nowTop = computed(() => {
        const { from, to } = this.hours();
        const m = this.now().getHours() * 60 + this.now().getMinutes();
        return m < from * 60 || m > to * 60 ? null : (m - from * 60) / 60 * HOUR;
    });

    rangeLabel = computed(() => {
        const v = this.visible();
        if (!v.length) return '';
        const a = v[0].date, b = v[v.length - 1].date;
        if (v.length === 1) return format(a, 'EEEE, MMMM d');
        return isSameMonth(a, b) ? `${format(a, 'MMMM d')} – ${format(b, 'd, yyyy')}` : `${format(a, 'MMM d')} – ${format(b, 'MMM d, yyyy')}`;
    });

    private homeIndex = computed(() => {
        const today = format(this.now(), 'yyyy-MM-dd');
        return Math.max(0, this.tripDays().findIndex(d => format(d, 'yyyy-MM-dd') === today));
    });
    homeLabel = computed(() => this.tripDays().some(d => format(d, 'yyyy-MM-dd') === format(this.now(), 'yyyy-MM-dd')) ? 'Today' : 'Day 1');

    constructor() {
        const destroy = inject(DestroyRef);

        // Fit the number of days to the page width
        afterNextRender(() => {
            const ro = new ResizeObserver(([e]) => this.width.set(e.contentRect.width));
            ro.observe(this.host.nativeElement);
            destroy.onDestroy(() => ro.disconnect());
        });

        // Keep present day and the now line current
        const timer = setInterval(() => this.now.set(new Date()), 60_000);
        destroy.onDestroy(() => clearInterval(timer));

        // Opening a trip starts on the day chosen in the planner calendar
        effect(() => {
            this.store.activeTripId();
            untracked(() => {
            const sel = this.store.selectedDate();
            const i = sel ? this.tripDays().findIndex(d => format(d, 'yyyy-MM-dd') === sel) : -1;
            this.offset.set(i >= 0 ? i : this.homeIndex());
            });
        });

        // Stops the calendar from moving past the last day when the page gets wider
        effect(() => {
            const max = Math.max(0, this.tripDays().length - this.count());
            if (this.offset() > max) this.offset.set(max);
        });
    }

    page(step: number) {
        const max = Math.max(0, this.tripDays().length - this.count());
        this.offset.update(o => Math.min(max, Math.max(0, o + step * this.count())));
    }

    jumpHome() { this.offset.set(this.homeIndex()); }

    dow(d: Date) { return format(d, 'EEE'); }

    // read-only schedule with no editable functionality
    showInPlanner(s: Stop) {
        this.store.selectedDate.set(s.start.slice(0, 10));
        this.store.selectedStopId.set(s.id);
        this.router.navigate(['/planner']);
    }
}