import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { TripStore } from '../core/trip-store';
import { TripRepo } from '../core/trip-repo';
import { AuthService } from '../core/auth';
import { mergeGroupPreferences } from '../core/group-prefs';
import { to12h } from '../core/time';
import { VoteField, VoteService } from '../core/votes';
import { ExplanationModeService } from '../core/explanation-mode';
import { ExplanationMode } from '../core/models';

// Compact group summary under the trip title; expands to merged preferences, the shared budget,
// group votes on conflicts and "add member" selection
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
          @if (votes.openCount()) {
            <span class="badge">{{ votes.openCount() }} {{ votes.openCount() === 1 ? 'vote' : 'votes' }} open</span>
          } @else if (otherConflicts().length) {
            <span class="badge">{{ otherConflicts().length }} {{ otherConflicts().length === 1 ? 'conflict' : 'conflicts' }}</span>
          }
          <svg class="chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>

        @if (open()) {
          <div class="body">
            <dl class="merged">
              <div><dt>Active hours</dt><dd>{{ g.merged.activeHours ? timeTo12H(g.merged.activeHours.start) + ' – ' + timeTo12H(g.merged.activeHours.end) : '—' }}</dd></div>
              <div><dt>Pace</dt><dd>{{ g.merged.pace ?? '—' }}</dd></div>
              <div><dt>Dietary</dt><dd>{{ g.merged.dietary.join(', ') || 'None' }}</dd></div>
              <div class="wide"><dt>Shared interests</dt><dd>{{ sharedInterests().join(', ') || 'None in common' }}</dd></div>
            </dl>

            <!-- Shared budget: anyone can edit; shows who changed it last -->
            <div class="label">Daily budget per person</div>
            <div class="budget-row">
              <span class="cur">$</span>
              <input #b class="field budget" type="number" min="0" placeholder="No budget"
                     [value]="g.merged.budgetPerDay ?? ''" aria-label="Daily budget per person"
                     (keydown.enter)="b.blur()" (blur)="saveBudget(b.value)" />
              <span class="edited">
                @if (store.activeTrip()?.budgetEditedBy; as e) {
                  Last edited by
                  @if (e.photoURL) { <img class="pic" [src]="e.photoURL" [alt]="e.name" referrerpolicy="no-referrer" /> }
                  @else { <span class="avatar pic">{{ initials(e.name) }}</span> }
                  {{ e.name }}
                } @else {
                  Lowest budget in the group
                }
              </span>
            </div>

            <div class="label">Suggestion details</div>
            <div class="explain-row">
              <div class="seg" role="radiogroup" aria-label="Suggestion details">
                @for (m of explain.modes; track m) {
                  <button type="button" role="radio" [attr.aria-checked]="explain.mode() === m"
                          [class.on]="explain.mode() === m" (click)="explain.set(m)">{{ modeLabel[m] }}</button>
                }
              </div>
              <span class="hint">How much the planner explains each suggested place.</span>
            </div>

            @if (votes.polls().length) {
              <div class="label">Group votes</div>
              @for (p of votes.polls(); track p.field) {
                <div class="poll">
                  <div class="q">
                    <span>{{ p.question }}</span>
                    <span class="state" [attr.data-s]="p.status">
                      @switch (p.status) {
                        @case ('decided') { Decided: {{ p.winnerLabel }} }
                        @case ('tied') { Tied, change a vote to break it }
                        @default { {{ p.voted }} of {{ p.total }} voted }
                      }
                    </span>
                  </div>
                  <div class="opts">
                    @for (o of p.options; track o.key) {
                      <button class="opt" [class.mine]="p.mine === o.key" [class.win]="p.winner === o.key"
                              (click)="castVote(p.field, o.key)" [attr.title]="o.voters.length ? 'Voted: ' + o.voters.join(', ') : 'No votes yet'">
                        <span class="ol">{{ o.label }}</span>
                        <span class="ow">Preferred by {{ o.owners.join(', ') }}</span>
                        <span class="oc">{{ o.count }}</span>
                      </button>
                    }
                  </div>
                </div>
              }
            }

            @if (otherConflicts().length) {
              <ul class="conflicts">
                @for (c of otherConflicts(); track c.field) { <li>{{ c.message }}</li> }
              </ul>
            }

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
    .merged{display:flex;flex-wrap:wrap;gap:8px 28px;margin:10px 0}
    .merged dt{font-size:11px;color:var(--muted)}
    .merged dd{margin:0;font-size:13px;text-transform:capitalize}

    .budget-row{display:flex;align-items:center;gap:6px;margin-bottom:6px}
    .cur{color:var(--muted)}
    .budget{width:110px}
    .edited{display:flex;align-items:center;gap:6px;margin-left:auto;font-size:12px;color:var(--muted)}
    .pic{width:20px;height:20px;border-radius:50%;font-size:9px;object-fit:cover}
    .explain-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px}
    .hint{font-size:12px;color:var(--muted)}

    .poll{border:1px solid var(--line-soft);border-radius:8px;padding:8px 10px;margin-bottom:8px}
    .q{display:flex;justify-content:space-between;gap:8px;font-size:13px;font-weight:500;margin-bottom:6px}
    .state{font-size:11px;font-weight:500;color:var(--muted);white-space:nowrap}
    .state[data-s="decided"]{color:var(--good)}
    .state[data-s="tied"]{color:var(--warn)}
    .opts{display:flex;flex-wrap:wrap;gap:6px}
    .opt{display:grid;grid-template-columns:1fr auto;column-gap:10px;align-items:center;min-width:140px;padding:6px 10px;
         border:1px solid var(--line);border-radius:8px;background:var(--card);cursor:pointer;text-align:left;font:13px var(--sans);color:var(--ink)}
    .opt:hover{border-color:#cfc7b9}
    .opt.mine{border-color:var(--accent);background:var(--accent-faint)}
    .opt.win{border-color:var(--good);box-shadow:inset 0 0 0 1px var(--good)}
    .ol{font-weight:500}
    .ow{grid-column:1;font-size:11px;color:var(--muted)}
    .oc{grid-row:1 / span 2;grid-column:2;font-weight:600;font-variant-numeric:tabular-nums}

    .conflicts{margin:0 0 8px;padding:8px 12px 8px 26px;background:var(--warn-soft);border-radius:8px;color:#6b4a10;font-size:12px}
    .label{font-size:11px;color:var(--muted);margin:10px 0 4px}
    .row{display:flex;gap:8px;align-items:center}
    .grow{flex:1}
    .err{margin-top:6px;color:#b00020;font-size:12px}`],
})
export class GroupPrefsPanel {
  store = inject(TripStore);
  votes = inject(VoteService);
  private repo = inject(TripRepo);
  private auth = inject(AuthService);
  open = signal(false);
  explain = inject(ExplanationModeService);
  readonly modeLabel: Record<ExplanationMode, string> = { none: 'None', reason: 'Reason', evidence: 'Evidence' };
  err = signal<string | null>(null);
  readonly timeTo12H = to12h;

  // Short preference summary shown in the collapsed header
  summary = computed(() => {
    const m = this.store.groupPrefs()?.merged;
    if (!m) return '';
    return [m.budgetPerDay != null ? `$${m.budgetPerDay}/day` : '', m.pace ?? '', m.dietary.join(', ')]
      .filter(Boolean).join(' · ');
  });

  // Interests held by 2+ members, most shared first; solo trips just show their top 3
  sharedInterests = computed(() => {
    const g = this.store.groupPrefs();
    if (!g) return [];
    if (g.members.length < 2) return g.merged.interests.slice(0, 3);
    const counts = new Map<string, number>();
    g.members.flatMap(m => m.preferences.interests ?? []).forEach(i => counts.set(i, (counts.get(i) ?? 0) + 1));
    return g.merged.interests.filter(i => (counts.get(i) ?? 0) >= 2).slice(0, 3);
  });

  // Conflicts without a poll
  otherConflicts = computed(() => {
    const polled = new Set(this.votes.polls().map(p => p.field as string));
    return (this.store.groupPrefs()?.conflicts ?? []).filter(c => !polled.has(c.field) && c.field !== 'budgetPerDay');
  });

  constructor() {
    // When anyone changes the trip's overrides, re-merge so the panel and planner stay current
    effect(() => {
      const overrides = this.store.activeTrip()?.overrides;
      untracked(() => {
        const g = this.store.groupPrefs();
        if (!g || !overrides) return;
        const next = mergeGroupPreferences(g.members, overrides);
        if (JSON.stringify(next.merged) !== JSON.stringify(g.merged)) this.store.groupPrefs.set(next);
      });
    });
  }

  initials(name: string): string {
    return name.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map(p => p[0]!.toUpperCase()).join('');
  }

  // Save the shared budget and who set it; an empty box goes back to the lowest profile budget
  async saveBudget(raw: string) {
    const t = this.store.activeTrip(), g = this.store.groupPrefs(), u = this.auth.user();
    if (!t || !g || !u) return;
    const value = raw.trim() === '' ? null : Math.max(0, Math.round(Number(raw)));
    if (value !== null && !Number.isFinite(value)) return;
    if ((t.overrides.budgetPerDay ?? null) === value) return;      // unchanged

    const overrides = { ...t.overrides };
    if (value === null) delete overrides.budgetPerDay; else overrides.budgetPerDay = value;
    const budgetEditedBy = value === null ? null
      : { uid: u.uid, name: u.displayName || u.email || 'Traveler', photoURL: u.photoURL ?? null };

    this.store.patchActiveTrip({ overrides, budgetEditedBy });
    this.store.groupPrefs.set(mergeGroupPreferences(g.members, overrides));
    this.err.set(null);
    try { await this.repo.updateTrip(t.id, { overrides, budgetEditedBy }); }
    catch (e: any) { this.err.set(e?.message ?? 'Could not save the budget.'); }
  }

  // Cast a vote, or show why it failed
  async castVote(field: VoteField, key: string) {
    this.err.set(null);
    try { await this.votes.vote(field, key); }
    catch (e: any) { this.err.set(e?.message ?? 'Could not save your vote.'); }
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