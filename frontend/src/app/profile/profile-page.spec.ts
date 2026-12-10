import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Firestore } from '@angular/fire/firestore';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AuthService } from '../core/auth';
import { TripRepo } from '../core/trip-repo';
import { TripStore } from '../core/trip-store';
import { DIETARY, PACE_OPTIONS, ProfilePage } from './profile-page';

describe('ProfilePage preferences UX', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [ProfilePage],
      providers: [
        provideRouter([]),
        { provide: Firestore, useValue: {} },
        { provide: AuthService, useValue: { user: () => null } },
        { provide: TripRepo, useValue: { loadGroupPrefs: vi.fn() } },
        { provide: MatSnackBar, useValue: { open: vi.fn(() => ({ onAction: () => ({ subscribe: vi.fn() }) })) } },
      ],
    });
  });

  it('includes lactose-intolerant and concrete pace/activity descriptions', async () => {
    expect(DIETARY).toContain('lactose-intolerant');
    expect(PACE_OPTIONS.map(o => o.label)).toEqual([
      'Relaxed (up to 3 stops/day)',
      'Balanced (up to 5 stops/day)',
      'Packed (up to 7 stops/day)',
    ]);

    const fixture = TestBed.createComponent(ProfilePage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Balanced (up to 5 stops/day)');
    expect(text).toContain('Moderate walking and casual sightseeing');
    expect(text).toContain('Limits travel time between your hotel and must-do stops');
  });

  it('supports hotel travel preset chips and custom dietary entries', () => {
    const fixture = TestBed.createComponent(ProfilePage);
    const comp = fixture.componentInstance;
    fixture.detectChanges();

    comp.setMaxTravel(30);
    fixture.detectChanges();
    expect(comp.form.controls.maxTravelMinutes.value).toBe(30);
    comp.setMaxTravel(null);
    expect(comp.form.controls.maxTravelMinutes.value).toBeNull();

    // Custom entry matching a built-in option selects the built-in option instead of duplicating
    comp.customDietaryDraft.set('Lactose-Intolerant, shellfish allergy');
    comp.addCustomDietary();
    fixture.detectChanges();
    expect(comp.form.controls.dietary.value).toContain('lactose-intolerant');
    expect(comp.customDietary()).toEqual(['shellfish allergy']);
    expect(fixture.nativeElement.textContent).toContain('shellfish allergy');

    comp.removeCustomDietary('shellfish allergy');
    expect(comp.customDietary()).toEqual([]);
  });

  it('allows past-midnight bedtimes up to 3:00 AM next day and rejects invalid active hours', () => {
    const store = TestBed.inject(TripStore);
    store.profileSaved.set(false);
    const fixture = TestBed.createComponent(ProfilePage);
    const comp = fixture.componentInstance;
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.welcome')).not.toBeNull();

    comp.form.patchValue({ activeStart: '09:00', activeEnd: '02:00' });
    fixture.detectChanges();
    expect(comp.lateNightBedtime()).toBe(true);
    expect(comp.activeHoursInvalid()).toBe(false);
    expect(comp.form.valid).toBe(true);
    expect(fixture.nativeElement.querySelector('.next-day-badge')?.textContent).toContain('Next day');

    comp.setBedtime('03:00');
    fixture.detectChanges();
    expect(comp.lateNightBedtime()).toBe(true);
    expect(comp.form.valid).toBe(true);

    // 4:00 AM is past the late-night cutoff and rejected with an inline error
    comp.setBedtime('04:00');
    fixture.detectChanges();
    expect(comp.activeHoursInvalid()).toBe(true);
    expect(comp.form.invalid).toBe(true);
    expect(fixture.nativeElement.querySelector('.field-error')).not.toBeNull();
  });
});
