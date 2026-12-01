import { Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { MatMenuModule } from '@angular/material/menu';
import { MatDialog } from '@angular/material/dialog';
import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import { TripStore } from '../core/trip-store';
import { TripRepo } from '../core/trip-repo';
import { Trip } from '../core/models';
import { NewTripDialog, NewTripResult } from './new-trip-dialog';

// Trip date range display
function dateRange(start: string, end: string): string {
  const a = parseISO(start), b = parseISO(end);
  const year = b.getFullYear() !== new Date().getFullYear() ? `, ${b.getFullYear()}` : '';
  if (start === end) return format(a, 'MMM d') + year;
  const right = a.getMonth() === b.getMonth() ? format(b, 'd') : format(b, 'MMM d');
  return `${format(a, 'MMM d')} – ${right}${year}`;
}

// Time label for trip dates
function relative(trip: Trip, today: string): string {
  if (trip.startDate <= today && today <= trip.endDate) return 'now';
  const days = trip.startDate > today
    ? differenceInCalendarDays(parseISO(trip.startDate), parseISO(today))
    : differenceInCalendarDays(parseISO(today), parseISO(trip.endDate));
  if (days < 7) return `${days}d`;
  if (days < 30) return `${Math.round(days / 7)}w`;
  if (days < 365) return `${Math.round(days / 30)}mo`;
  return `${Math.round(days / 365)}y`;
}

// Sidebar trip list: new trip button, trips grouping, rename / delete of trips
@Component({
  selector: 'app-trip-list',
  imports: [MatMenuModule],
  host: { '(document:keydown.alt.n)': 'shortcut($event)' },   // Alt+N = new trip creation via keyboard
  template: `
    <div class="top">
      <button class="new" (click)="newTrip()">
        <span class="plus">+</span> New trip <kbd>Alt N</kbd>
      </button>
    </div>

    <div class="scroll">
      @for (g of groups(); track g.label) {
        @if (g.items.length) {
          <div class="section">{{ g.label }}</div>
          <ul>
            @for (it of g.items; track it.trip.id) {
              <li [class.active]="it.trip.id === store.activeTripId()" (click)="open(it.trip.id)">
                <span class="dot" [attr.data-kind]="it.dot"></span>
                <div class="text">
                  @if (editingId() === it.trip.id) {
                    <input #name class="field rename" [value]="it.trip.name" (click)="$event.stopPropagation()"
                           (keydown.enter)="rename(it.trip.id, name.value)" (blur)="rename(it.trip.id, name.value)" autofocus />
                  } @else {
                    <div class="name">{{ it.trip.name }}</div>
                    <div class="meta">{{ it.dates }}</div>
                  }
                </div>
                <span class="rel">{{ it.rel }}</span>
                <button class="more" [matMenuTriggerFor]="m" (click)="$event.stopPropagation()" aria-label="Trip options">⋯</button>
                <mat-menu #m="matMenu">
                  <button mat-menu-item (click)="editingId.set(it.trip.id)">Rename</button>
                  <button mat-menu-item (click)="remove(it.trip.id)">Delete</button>
                </mat-menu>
              </li>
            }
          </ul>
        }
      }
      @if (!store.trips().length) { <div class="empty">No trips yet. Create one to start planning.</div> }
    </div>

    @if (error()) { <div class="err">{{ error() }}</div> }`,
  styles: [`
    :host{display:flex;flex-direction:column;min-height:0}
    .top{padding:4px 12px 10px}
    .new{display:flex;align-items:center;gap:8px;width:100%;height:36px;padding:0 12px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--ink);font:500 14px var(--sans);cursor:pointer}
    .new:hover{background:#fbfaf7}
    .plus{font-size:18px;line-height:1}
    kbd{margin-left:auto;font:11px var(--sans);color:var(--muted)}
    .scroll{flex:1;min-height:0;overflow:auto;padding:0 8px}
    .section{padding:12px 8px 4px;font-size:12px;color:var(--muted)}
    ul{list-style:none;margin:0;padding:0}
    li{position:relative;display:flex;align-items:flex-start;gap:8px;padding:7px 8px;border-radius:8px;cursor:pointer}
    li:hover{background:#e6e1d7}
    li.active{background:#e2ddd2}
    .dot{flex-shrink:0;width:7px;height:7px;border-radius:50%;margin-top:7px;background:#b9b4aa}
    .dot[data-kind="active"]{background:var(--accent)}
    .dot[data-kind="planned"]{background:var(--navy)}
    .text{flex:1;min-width:0}
    .name{font-size:13px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .meta{font-size:11px;color:var(--muted)}
    .rel{font-size:11px;color:var(--muted);margin-top:2px}
    .more{position:absolute;right:6px;top:6px;display:none;border:0;background:transparent;color:var(--ink-2);font-size:16px;cursor:pointer;padding:0 4px;border-radius:4px}
    li:hover .more{display:block} li:hover .rel{visibility:hidden}
    .rename{width:100%;height:26px}
    .empty{padding:16px 8px;color:var(--muted);font-size:13px}
    .demo{margin:4px 12px;border:0;background:transparent;color:var(--muted);font:12px var(--sans);cursor:pointer;text-align:left;padding:4px}
    .demo:hover{color:var(--ink)}
    .err{color:#b00020;padding:4px 16px;font-size:12px}`],
})
export class TripList {
  store = inject(TripStore);
  private repo = inject(TripRepo);
  private dialog = inject(MatDialog);
  private router = inject(Router);
  editingId = signal<string | null>(null);
  busy = signal(false);
  error = signal<string | null>(null);

  // Upcoming and Past sections in the trips list
  groups = computed(() => {
    const today = format(new Date(), 'yyyy-MM-dd');
    const active = this.store.activeTripId();
    const row = (trip: Trip) => ({
      trip,
      dates: trip.startDate ? dateRange(trip.startDate, trip.endDate) : 'No dates',
      rel: trip.startDate ? relative(trip, today) : '',
      dot: trip.id === active ? 'active' : trip.status === 'planned' ? 'planned' : 'draft',
    });
    const trips = this.store.trips();
    const upcoming = trips.filter(t => !t.endDate || t.endDate >= today).sort((a, b) => a.startDate.localeCompare(b.startDate));
    const past = trips.filter(t => t.endDate && t.endDate < today).sort((a, b) => b.endDate.localeCompare(a.endDate));
    return [{ label: 'Upcoming', items: upcoming.map(row) }, { label: 'Past', items: past.map(row) }];
  });

  shortcut(e: Event) { e.preventDefault(); this.newTrip(); }

  // Select a trip, load its chat history and group preferences, and show the planner
  open(id: string) {
    this.error.set(null);
    this.store.selectTrip(id);
    this.repo.loadTripContext(id).catch(e => this.error.set(e.message));
    if (!this.router.url.startsWith('/planner')) this.router.navigate(['/planner']);
  }

  // Save a new name or if left blank, then cancel
  async rename(id: string, name: string) {
    this.editingId.set(null);
    if (!name.trim()) return;
    try { await this.repo.updateTrip(id, { name: name.trim() }); }
    catch (e: any) { this.error.set(e.message); }
  }

  // Delete after confirmation
  async remove(id: string) {
    if (!confirm('Delete this trip?')) return;
    try { await this.repo.deleteTrip(id); }
    catch { this.error.set('Only the trip owner can delete it.'); }
  }

  // Starting questionnaire for trip
  newTrip() {
    this.dialog.open(NewTripDialog, { width: '520px' }).afterClosed().subscribe(async (r?: NewTripResult) => {
      if (!r) return;
      try { this.open(await this.repo.createTrip(r)); }
      catch (e: any) { this.error.set(e.message); }
    });
  }
}
