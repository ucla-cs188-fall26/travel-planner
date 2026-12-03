import { Injectable, Injector, computed, effect, inject, runInInjectionContext, signal, untracked } from '@angular/core';
import { Firestore, collection, doc, onSnapshot, serverTimestamp, setDoc } from '@angular/fire/firestore';
import { TripStore } from './trip-store';
import { TripRepo } from './trip-repo';
import { AuthService } from './auth';
import { mergeGroupPreferences } from './group-prefs';
import { Preferences } from './models';
import { to12h } from './time';

export type VoteField = 'pace' | 'activityLevel' | 'budgetPerDay' | 'activeHours';
const FIELDS: VoteField[] = ['pace', 'activityLevel', 'budgetPerDay', 'activeHours'];
const QUESTIONS: Record<VoteField, string> = {
  pace: 'What pace should the trip have?',
  activityLevel: 'How active should the days be?',
  budgetPerDay: 'What daily budget should we plan for?',
  activeHours: 'Which hours should each day cover?',
};

// One document per member at trips/{tripId}/votes/{uid}
interface Ballot { uid: string; name: string; votes: Partial<Record<VoteField, string>>; }

export interface PollOption { key: string; value: unknown; label: string; owners: string[]; voters: string[]; count: number; }
export interface Poll {
  field: VoteField; question: string; options: PollOption[];
  status: 'open' | 'decided' | 'tied'; winner: string | null; winnerLabel: string;
  voted: number; total: number; mine: string | null;
}

// Label shown on each option
function label(field: VoteField, v: any): string {
  if (field === 'budgetPerDay') return `$${v} / day`;
  if (field === 'activeHours') return `${to12h(v.start)} – ${to12h(v.end)}`;
  return String(v).charAt(0).toUpperCase() + String(v).slice(1);
}

// Turns each group preference conflict into a poll built from members' own preferences.
// A decided poll's winner is written into the trip's overrides.
@Injectable({ providedIn: 'root' })
export class VoteService {
  private db = inject(Firestore);
  private injector = inject(Injector);
  private store = inject(TripStore);
  private repo = inject(TripRepo);
  private auth = inject(AuthService);

  private ballots = signal<Ballot[]>([]);

  polls = computed<Poll[]>(() => {
    const g = this.store.groupPrefs();
    if (!g) return [];
    const memberIds = new Set(g.members.map(m => m.uid));
    const ballots = this.ballots().filter(b => memberIds.has(b.uid));
    const me = this.auth.user()?.uid;
    const conflicted = new Set(g.conflicts.map(c => c.field));

    return FIELDS.filter(f => conflicted.has(f)).flatMap(field => {
      // One option per distinct value in members' profiles
      const options = new Map<string, PollOption>();
      for (const m of g.members) {
        const v = (m.preferences as any)[field];
        if (v == null) continue;
        const key = JSON.stringify(v);
        const o: PollOption = options.get(key) ?? { key, value: v, label: label(field, v), owners: [], voters: [], count: 0 };
        o.owners.push(m.name);
        options.set(key, o);
      }
      if (options.size < 2) return [];

      // Count votes
      let voted = 0;
      for (const b of ballots) {
        const o = options.get(b.votes[field] ?? '');
        if (!o) continue;
        o.voters.push(b.name);
        o.count++;
        voted++;
      }

      // Decided: a majority in votes or everyone voted and one option is clearly favored. 
      // Tied: everyone voted but same votes (no clear winner)
      const list = [...options.values()];
      const total = g.members.length;
      const top = Math.max(...list.map(o => o.count));
      const leaders = list.filter(o => o.count === top && top > 0);
      const allVoted = voted >= total;
      const decided = top > total / 2 || (allVoted && leaders.length === 1);
      const winner = decided ? leaders[0].key : null;
      const mine = ballots.find(b => b.uid === me)?.votes[field] ?? null;

      return [{
        field, question: QUESTIONS[field], options: list,
        status: decided ? 'decided' : allVoted ? 'tied' : 'open',
        winner, winnerLabel: winner ? options.get(winner)!.label : '',
        voted, total, mine,
      } satisfies Poll];
    });
  });

  openCount = computed(() => this.polls().filter(p => p.status !== 'decided').length);

  constructor() {
    // Listen to the active trip's ballots live
    effect(onCleanup => {
      const id = this.store.activeTripId();
      this.ballots.set([]);
      if (!id) return;
      const unsub = runInInjectionContext(this.injector, () =>
        onSnapshot(collection(this.db, 'trips', id, 'votes'), snap => this.ballots.set(snap.docs.map(d => d.data() as Ballot))));
      onCleanup(unsub);
    });

    // Write decided results into the trip's overrides only when they differ
    effect(() => {
      const polls = this.polls();
      untracked(() => {
        const t = this.store.activeTrip(), g = this.store.groupPrefs();
        if (!t || !g) return;
        const overrides: Partial<Preferences> = { ...t.overrides };
        let changed = false;
        for (const p of polls) {
          if (p.status !== 'decided' || !p.winner) continue;
          const value = p.options.find(o => o.key === p.winner)!.value;
          if (JSON.stringify((overrides as any)[p.field]) === p.winner) continue;
          (overrides as any)[p.field] = value;
          changed = true;
        }
        if (!changed) return;
        this.store.patchActiveTrip({ overrides });
        this.store.groupPrefs.set(mergeGroupPreferences(g.members, overrides));
        this.repo.updateTrip(t.id, { overrides }).catch(() => {});
      });
    });
  }

  // Cast or change the current user's vote on one poll
  async vote(field: VoteField, key: string) {
    const id = this.store.activeTripId(), u = this.auth.user();
    if (!id || !u) return;
    await setDoc(doc(this.db, 'trips', id, 'votes', u.uid), {
      uid: u.uid,
      name: u.displayName || u.email || 'Traveller',
      votes: { [field]: key },
      updatedAt: serverTimestamp(),
    }, { merge: true });
  }
}