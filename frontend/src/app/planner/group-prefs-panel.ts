import { Component, computed, inject, signal } from '@angular/core';
import { TripStore } from '../core/trip-store';
import { TripRepo } from '../core/trip-repo';
import { mergeGroupPreferences } from '../core/group-prefs';
import { Preferences } from '../core/models';
import { to12h } from '../core/time';

// Compact group summary under the trip title; expands to merged preferences, conflicts,
// trip-only overrides and "add member" selection
@Component({
  selector: 'app-group-prefs-panel',
  template: `
    @if (store.groupPrefs(); as g) {
      <div class="group" [class.open]="open()">
        <button class="head" (click)="open.set(!open())" [attr.aria-expanded]="open()">
          <span class="faces">
            @for (m of g.members.slice(0, 4); track m.uid) { <span class="avatar">{{ initials(m.name) }}</span> }
          </span>
          <span class="title">{{ g.members.length }} {{ g.members.length === 1 ? 'traveller' : 'travellers' }}</span>
          <span class="sum">{{ summary() }}</span>
          @if (g.conflicts.length) { <span class="badge">{{ g.conflicts.length }} {{ g.conflicts.length === 1 ? 'conflict' : 'conflicts' }}</span> }
          <svg class="chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>

        @if (open()) {
          <div class="body">
            <dl class="merged">  <!-- What the planner uses for everyone -->
              <div><dt>Budget</dt><dd>{{ g.merged.budgetPerDay != null ? '$' + g.merged.budgetPerDay + ' / day' : '—' }}</dd></div>
              <div><dt>Active hours</dt><dd>{{ g.merged.activeHours ? timeTo12H(g.merged.activeHours.start) + '–' + timeTo12H(g.merged.activeHours.end) : '—' }}</dd></div>
              <div><dt>Pace</dt><dd>{{ g.merged.pace ?? '—' }}</dd></div>
              <div><dt>Dietary</dt><dd>{{ g.merged.dietary.join(', ') || 'None' }}</dd></div>
              <div><dt>Shared interests</dt><dd>{{ g.merged.interests.slice(0, 3).join(', ') || '—' }}</dd></div>
            </dl>

            @if (g.conflicts.length) {
              <ul class="conflicts">
                @for (c of g.conflicts; track c.field) { <li>{{ c.message }}</li> }
              </ul>
            }

            <div class="label">For this trip only</div>
            <div class="row">
              <select #pace class="field" aria-label="Pace">
                <option value="relaxed" [selected]="g.merged.pace === 'relaxed'">Relaxed pace</option>
                <option value="balanced" [selected]="g.merged.pace === 'balanced'">Balanced pace</option>
                <option value="packed" [selected]="g.merged.pace === 'packed'">Packed pace</option>
              </select>
              <input #budget class="field budget" type="number" min="0" placeholder="Budget / day"
                     [value]="g.merged.budgetPerDay ?? ''" aria-label="Budget per day" />
              <button class="btn small" (click)="override(pace.value, budget.value)">Apply</button>
            </div>

            <div class="label">Add a traveller</div>
            <div class="row">
              <input #email class="field grow" type="email" placeholder="friend@example.com" aria-label="Email"
                     (keydown.enter)="add(email.value); email.value = ''" />
              <button class="btn small" (click)="add(email.value); email.value = ''">Add</button>
            </div>
            @if (err()) { <div class="err">{{ err() }}</div> }
          </div>
        }
      </div>
    }`,
  styles: [`
    .group{margin:0 24px 12px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
    .head{display:flex;align-items:center;gap:10px;width:100%;padding:8px 12px;border:0;background:transparent;cursor:pointer;color:var(--ink);font:13px var(--sans);text-align:left}
    .faces{display:flex}
    .faces .avatar{width:22px;height:22px;font-size:9px;border:2px solid var(--card)}
    .faces .avatar + .avatar{margin-left:-6px}
    .title{font-weight:600}
    .sum{flex:1;min-width:0;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .badge{padding:1px 8px;border-radius:999px;background:var(--warn-soft);color:var(--warn);font-size:11px;font-weight:600;white-space:nowrap}
    .chev{color:var(--muted);transition:transform .15s}
    .open .chev{transform:rotate(180deg)}
    .body{padding:4px 12px 12px;border-top:1px solid var(--line-soft)}
    .merged{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px 16px;margin:10px 0}
    .merged dt{font-size:11px;color:var(--muted)}
    .merged dd{margin:0;font-size:13px;text-transform:capitalize}
    .conflicts{margin:0 0 8px;padding:8px 12px 8px 26px;background:var(--warn-soft);border-radius:8px;color:#6b4a10;font-size:12px}
    .label{font-size:11px;color:var(--muted);margin:10px 0 4px}
    .row{display:flex;gap:8px;align-items:center}
    .budget{width:120px}.grow{flex:1}
    .err{margin-top:6px;color:#b00020;font-size:12px}`],
})
export class GroupPrefsPanel {
  store = inject(TripStore);
  private repo = inject(TripRepo);
  open = signal(false);
  err = signal<string | null>(null);
  readonly timeTo12H = to12h;

  // redacted info of preference summary shown in the collapsed header
  summary = computed(() => {
    const m = this.store.groupPrefs()?.merged;
    if (!m) return '';
    return [m.budgetPerDay != null ? `$${m.budgetPerDay}/day` : '', m.pace ?? '', m.dietary.join(', ')]
      .filter(Boolean).join(' · ');
  });

  initials(name: string): string {
    return name.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map(p => p[0]!.toUpperCase()).join('');
  }

  // Save trip-only overrides, then re-merge so the panel and next LLM request use them
  async override(pace: string | undefined, budget: string) {
    const t = this.store.activeTrip(), g = this.store.groupPrefs();
    if (!t || !g) return;
    const overrides: Partial<Preferences> = { ...t.overrides };
    if (pace) overrides.pace = pace as Preferences['pace'];
    if (budget) overrides.budgetPerDay = Number(budget); else delete overrides.budgetPerDay;
    this.store.patchActiveTrip({ overrides });
    this.store.groupPrefs.set(mergeGroupPreferences(g.members, overrides));
    await this.repo.updateTrip(t.id, { overrides });
  }

  // Add a member, or show an error if they haven't signed in yet
  async add(email: string) {
    const t = this.store.activeTrip();
    if (!t || !email.trim()) return;
    this.err.set(null);
    try { await this.repo.addMember(t.id, email.trim()); }
    catch (e: any) { this.err.set(e.message); }
  }
}
