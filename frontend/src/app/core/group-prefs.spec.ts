import { mergeGroupPreferences } from './group-prefs';
import { ActiveHoursSchema, hasSavedPreferences } from './models';
import { formatActiveHours, isLateNightEnd, isValidActiveHours } from './time';

describe('Group preferences and late-night active hours', () => {
  it('merges past-midnight bedtimes cleanly without false overlap conflicts', () => {
    const solo = mergeGroupPreferences([
      { uid: 'a', name: 'Alex', preferences: { activeHours: { start: '09:00', end: '02:00' } } },
    ]);
    expect(solo.merged.activeHours).toEqual({ start: '09:00', end: '02:00' });
    expect(solo.conflicts).toEqual([]);

    const mixed = mergeGroupPreferences([
      { uid: 'a', name: 'Alex', preferences: { activeHours: { start: '09:00', end: '23:00' } } },
      { uid: 'b', name: 'Sam', preferences: { activeHours: { start: '10:00', end: '02:00' } } },
    ]);
    expect(mixed.merged.activeHours).toEqual({ start: '10:00', end: '23:00' });
    expect(mixed.conflicts).toEqual([]);

    const bothLate = mergeGroupPreferences([
      { uid: 'a', name: 'Alex', preferences: { activeHours: { start: '10:00', end: '01:00' } } },
      { uid: 'b', name: 'Sam', preferences: { activeHours: { start: '11:00', end: '03:00' } } },
    ]);
    expect(bothLate.merged.activeHours).toEqual({ start: '11:00', end: '01:00' });
    expect(bothLate.conflicts).toEqual([]);

    const midnight = mergeGroupPreferences([
      { uid: 'a', name: 'Alex', preferences: { activeHours: { start: '09:00', end: '00:00' } } },
      { uid: 'b', name: 'Sam', preferences: { activeHours: { start: '09:30', end: '02:00' } } },
    ]);
    expect(midnight.merged.activeHours).toEqual({ start: '09:30', end: '00:00' });
    expect(midnight.conflicts).toEqual([]);
  });

  it('flags genuinely non-overlapping active hours even with a late-night member', () => {
    const disjoint = mergeGroupPreferences([
      { uid: 'a', name: 'Early', preferences: { activeHours: { start: '06:00', end: '11:00' } } },
      { uid: 'b', name: 'NightOwl', preferences: { activeHours: { start: '12:00', end: '02:00' } } },
    ]);
    expect(disjoint.merged.activeHours).toBeUndefined();
    expect(disjoint.conflicts.some(c => c.field === 'activeHours')).toBe(true);
  });

  it('validates and formats same-day and past-midnight active hours', () => {
    expect(isValidActiveHours('08:00', '22:00')).toBe(true);
    expect(isValidActiveHours('09:00', '00:00')).toBe(true);
    expect(isValidActiveHours('10:00', '02:00')).toBe(true);
    expect(isValidActiveHours('10:00', '03:00')).toBe(true);
    expect(isValidActiveHours('10:00', '04:00')).toBe(false);
    expect(isValidActiveHours('10:00', '08:00')).toBe(false);
    expect(isValidActiveHours('02:00', '01:00')).toBe(false);

    expect(isLateNightEnd('09:00', '02:00')).toBe(true);
    expect(isLateNightEnd('09:00', '22:00')).toBe(false);
    expect(formatActiveHours({ start: '09:00', end: '22:00' })).toBe('9:00 AM – 10:00 PM');
    expect(formatActiveHours({ start: '10:00', end: '02:00' })).toBe('10:00 AM – 2:00 AM (next day)');

    expect(ActiveHoursSchema.safeParse({ start: '10:00', end: '02:00' }).success).toBe(true);
    expect(ActiveHoursSchema.safeParse({ start: '10:00', end: '08:00' }).success).toBe(false);
  });

  it('unions lactose-intolerant and custom dietary entries and detects saved profiles', () => {
    const merged = mergeGroupPreferences([
      { uid: 'a', name: 'Alex', preferences: { dietary: ['lactose-intolerant', 'shellfish allergy'] } },
      { uid: 'b', name: 'Sam', preferences: { dietary: ['vegetarian', 'lactose-intolerant'] } },
    ]);
    expect(merged.merged.dietary).toEqual(['lactose-intolerant', 'shellfish allergy', 'vegetarian']);

    expect(hasSavedPreferences({ preferences: { interests: [], dietary: [] } })).toBe(false);
    expect(hasSavedPreferences({ preferencesSaved: true, preferences: { interests: [], dietary: [] } })).toBe(true);
    expect(hasSavedPreferences({ preferences: { pace: 'relaxed', interests: [], dietary: [] } })).toBe(true);
  });
});
