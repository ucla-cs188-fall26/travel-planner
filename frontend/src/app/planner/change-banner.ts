import { Component, computed, inject } from '@angular/core';
import { format, parseISO } from 'date-fns';
import { TripStore } from '../core/trip-store';
import { TripRepo } from '../core/trip-repo';
import { Stop } from '../core/models';

const when = (s: Stop) => format(parseISO(s.start), 'EEE d, h:mm a');

// Located above the chat box. Shows the planner's proposed itinerary change and asks for confirmation
@Component({
  selector: 'app-change-banner',
  template: `
    @if (store.changeStatus() === 'pending') {
      <div class="bar info">Checking your change with the planner…</div>
    } @else if (store.changeStatus() === 'error') {
      <div class="bar error">
        <span>{{ store.changeError() || "Couldn't get a suggestion for this change." }}</span>
        <span class="actions">
          <button class="btn small" (click)="undoEdit()">Undo change</button>
          <button class="btn small primary" (click)="keepEdit()">Keep my change</button>
        </span>
      </div>
    } @else if (store.preview(); as p) {
      <div class="card" role="region" aria-label="Proposed changes">
        <div class="title">Proposed changes <span class="note">not applied yet</span></div>
        <div class="body">
        <div class="summary">{{ p.summary }}</div>
        @if (diff().length) {
          <ul class="diff">
            @for (d of diff(); track $index) {
              <li><span class="kind" [attr.data-kind]="d.kind">{{ d.kind }}</span><b>{{ d.title }}</b><span class="detail">{{ d.detail }}</span></li>
            }
          </ul>
        } @else {
          <div class="detail">No times change.</div>
        }
        @for (w of p.warnings; track $index) { <div class="warn">{{ w }}</div> }
        </div>
        <div class="actions">
          <button class="btn small" (click)="cancel()">Cancel</button>
          <button class="btn small primary" (click)="apply()">Apply changes</button>
        </div>
      </div>
    } @else if (store.lastApplied() && store.canUndo()) {
      <div class="bar done">
        <span>Changes applied to the calendar and map.</span>
        <span class="actions">
          <button class="btn small" (click)="undo()">Undo</button>
          <button class="btn small ghost" (click)="store.dismissApplied()" aria-label="Dismiss">✕</button>
        </span>
      </div>
    }`,
  styles: [`
    :host{display:block;margin:0 24px}
    .bar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:8px 12px;margin-bottom:8px;border-radius:10px;font-size:13px}
    .info{background:#eef2f7;color:#2b3e55}
    .error{background:#fdecea;color:#8a1c12}
    .done{background:#e8f3ec;color:#1f5a40}
    .card{display:flex;flex-direction:column;max-height:50vh;margin-bottom:8px;padding:12px 14px;border:1px solid var(--accent-soft);border-left:4px solid var(--accent);border-radius:10px;background:var(--accent-faint)}
    .title{font-weight:600;flex-shrink:0}
    .body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain}
    .card .actions{flex-shrink:0;padding-top:8px}
    .note{margin-left:6px;font-weight:400;font-size:12px;color:var(--muted)}
    .summary{font-size:13px;color:var(--ink-2);margin:2px 0 8px}
    .diff{list-style:none;margin:0 0 8px;padding:0;display:flex;flex-direction:column;gap:4px;font-size:13px}
    .diff li{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
    .kind{min-width:62px;text-transform:capitalize;font-size:11px;font-weight:600;color:var(--accent)}
    .kind[data-kind="removed"]{color:#8a1c12}
    .kind[data-kind="added"]{color:var(--good)}
    .detail{color:var(--muted);font-size:12px}
    .warn{font-size:12px;color:var(--warn);margin-bottom:4px}
    .actions{display:flex;gap:6px;justify-content:flex-end}`],
})
export class ChangeBanner {
  store = inject(TripStore);
  private repo = inject(TripRepo);

  // the proposal changes compared with the saved itinerary
  diff = computed(() => {
    const p = this.store.preview(), t = this.store.activeTrip();
    if (!p || !t) return [];
    const before = new Map(t.stops.map(s => [s.id, s]));
    const after = new Set(p.stops.map(s => s.id));
    const rows: { kind: 'moved' | 'added' | 'removed'; title: string; detail: string }[] = [];
    for (const s of p.stops) {
      const b = before.get(s.id);
      if (!b) rows.push({ kind: 'added', title: s.title, detail: when(s) });
      else if (b.start !== s.start || b.end !== s.end) rows.push({ kind: 'moved', title: s.title, detail: `${when(b)} → ${when(s)}` });
    }
    for (const b of t.stops) if (!after.has(b.id)) rows.push({ kind: 'removed', title: b.title, detail: when(b) });
    return rows;
  });

  // Confirm: apply the proposal and save it
  apply() { this.store.acceptPreview(); this.repo.saveActiveStops(); }

  // Discard the proposal
  cancel() { this.store.revertPreview(); this.repo.saveActiveStops(); }

  // Undo the last applied change
  undo() { this.store.undo(); this.repo.saveActiveStops(); }

  // Stop-dialog edit with no suggestion 
  keepEdit() { this.store.clearEditSnapshot(); this.store.changeStatus.set('idle'); }
  undoEdit() { this.store.revertPreview(); this.store.changeStatus.set('idle'); this.repo.saveActiveStops(); }
}
