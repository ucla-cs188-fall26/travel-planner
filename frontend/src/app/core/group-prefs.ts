import { GroupPreferences, Preferences } from './models';
import { activeHoursRange, minutesToClock } from './time';

type Member = { uid: string; name: string; preferences: Partial<Preferences> };

const PACE_ORDER = ['relaxed', 'balanced', 'packed'] as const;
const LEVEL_ORDER = ['low', 'medium', 'high'] as const;

// Picks the most conservative value present, so nobody gets overworked
function mostConservative<T extends string>(values: (T | undefined)[], order: readonly T[]): T | undefined {
  const present = values.filter((v): v is T => !!v);
  return order.find(o => present.includes(o));
}

// Combines every member's preferences into one set the LLM plans against, and lists disagreements
export function mergeGroupPreferences(members: Member[], overrides: Partial<Preferences> = {}): GroupPreferences {
  const conflicts: GroupPreferences['conflicts'] = [];
  const prefs = members.map(m => m.preferences);

  // Dietary: union, so everyone can eat everywhere
  const dietary = [...new Set(prefs.flatMap(p => p.dietary ?? []))];

  // Budget: lowest budget is the cap; it also flags a big range
  const withBudget = members.filter(m => m.preferences.budgetPerDay != null);
  const budgets = withBudget.map(m => m.preferences.budgetPerDay!);
  const budgetPerDay = budgets.length ? Math.min(...budgets) : undefined;
  if (budgets.length > 1 && Math.max(...budgets) > budgetPerDay! * 1.5) {
    const low = withBudget.find(m => m.preferences.budgetPerDay === budgetPerDay)!;
    conflicts.push({ field: 'budgetPerDay', message: `Budgets range $${budgetPerDay}–$${Math.max(...budgets)}/day; using ${low.name}'s $${budgetPerDay}.` });
  }

  // Active hours: the overlap everyone is awake for (supporting late-night bedtimes up to 03:00 next day)
  const hours = prefs.map(p => p.activeHours).filter((h): h is { start: string; end: string } => !!h);
  let activeHours: Preferences['activeHours'];
  if (hours.length) {
    const ranges = hours.map(activeHoursRange);
    if (ranges.every((r): r is NonNullable<typeof r> => r !== null)) {
      const start = Math.max(...ranges.map(r => r.start));
      const end = Math.min(...ranges.map(r => r.end));
      if (start < end) activeHours = { start: minutesToClock(start), end: minutesToClock(end) };
      else conflicts.push({ field: 'activeHours', message: 'Members\' active hours don\'t overlap.' });
    } else {
      conflicts.push({ field: 'activeHours', message: 'One or more members have invalid active hours.' });
    }
  }

  // Interests: ordered by how many members share them
  const counts = new Map<string, number>();
  prefs.flatMap(p => p.interests ?? []).forEach(i => counts.set(i, (counts.get(i) ?? 0) + 1));
  const interests = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([i]) => i);

  // Pace and activity level: most conservative is chosen and flag disagreement with names
  const pace = mostConservative(prefs.map(p => p.pace), PACE_ORDER);
  if (new Set(prefs.map(p => p.pace).filter(Boolean)).size > 1) {
    conflicts.push({ field: 'pace', message: `Different pace: ${members.map(m => `${m.name} (${m.preferences.pace ?? '—'})`).join(', ')}.` });
  }
  const activityLevel = mostConservative(prefs.map(p => p.activityLevel), LEVEL_ORDER);
  if (new Set(prefs.map(p => p.activityLevel).filter(Boolean)).size > 1) {
    conflicts.push({ field: 'activityLevel', message: `Different activity levels: ${members.map(m => `${m.name} (${m.preferences.activityLevel ?? '—'})`).join(', ')}.` });
  }

  const lowest = (values: (number | undefined)[]) => {
    const present = values.filter((v): v is number => v != null);
    return present.length ? Math.min(...present) : undefined;
  };
  const hotelBudgetPerNight = lowest(prefs.map(p => p.hotelBudgetPerNight));
  const maxTravelMinutes = lowest(prefs.map(p => p.maxTravelMinutes));

  // Per-trip overrides win over the computed values
  const merged: Preferences = { budgetPerDay, activeHours, dietary, interests, pace, activityLevel,
                                hotelBudgetPerNight, maxTravelMinutes, ...overrides };
  return {
    members: members.map(m => ({ uid: m.uid, name: m.name, preferences: { interests: [], dietary: [], ...m.preferences } })),
    merged,
    conflicts,
  };
}