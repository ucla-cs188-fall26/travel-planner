import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { Firestore, doc, getDoc, updateDoc } from '@angular/fire/firestore';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatButtonModule } from '@angular/material/button';
import { MatSnackBar } from '@angular/material/snack-bar';
import { map } from 'rxjs';
import { AuthService } from '../core/auth';
import { PreferencesSchema, hasSavedPreferences } from '../core/models';
import { TripStore } from '../core/trip-store';
import { TripRepo } from '../core/trip-repo';
import { isLateNightEnd, isValidActiveHours } from '../core/time';
import { TimeField } from '../shared/time-field';

export const INTERESTS = ['nature', 'museum', 'shopping', 'history', 'photography', 'nightlife', 'food'];
export const DIETARY = ['vegetarian', 'vegan', 'halal', 'kosher', 'gluten-free', 'lactose-intolerant', 'nut allergy'];
export const MAX_TRAVEL_PRESETS = [15, 30, 45, 60] as const;
export const BEDTIME_PRESETS = [
  { value: '22:00', label: '10:00 PM' },
  { value: '00:00', label: '12:00 AM (+1)' },
  { value: '02:00', label: '2:00 AM (+1)' },
  { value: '03:00', label: '3:00 AM (+1)' },
] as const;

export const PACE_OPTIONS = [
  { value: 'relaxed', label: 'Relaxed (up to 3 stops/day)', detail: 'Unhurried days with plenty of downtime' },
  { value: 'balanced', label: 'Balanced (up to 5 stops/day)', detail: 'A steady mix of sights, meals, and breaks' },
  { value: 'packed', label: 'Packed (up to 7 stops/day)', detail: 'Maximize sights from morning through evening' },
] as const;

export const ACTIVITY_LEVEL_OPTIONS = [
  { value: 'low', label: 'Low', short: 'Low — minimal walking', detail: 'Minimal walking; mostly seated stops or transit' },
  { value: 'medium', label: 'Medium', short: 'Medium — moderate walking', detail: 'Moderate walking and casual sightseeing' },
  { value: 'high', label: 'High', short: 'High — long walks & active', detail: 'Long walks, hikes, or physically active outings' },
] as const;

// Personal preferences saved to users/{uid}.preferences; reused on every trip
@Component({
  selector: 'app-profile-page',
  imports: [ReactiveFormsModule, RouterLink, MatFormFieldModule, MatInputModule, MatSelectModule, MatButtonModule, TimeField],
  template: `
    <form class="form" [formGroup]="form" (ngSubmit)="save()">
      <div class="head">
        <div>
          <h2>Your Travel Preferences</h2>
          <p class="sub">Saved once and automatically merged with your group on every trip.</p>
        </div>
        <a class="btn ghost" routerLink="/planner">← Back to Planner</a>
      </div>

      @if (firstTime()) {
        <div class="welcome" role="status">
          <strong>Welcome!</strong> Set your defaults below and click <strong>Save</strong> so routed can tailor your first itinerary.
        </div>
      }

      <div class="row">
        <mat-form-field>
          <mat-label>Budget per day (USD)</mat-label>
          <input matInput type="number" min="0" formControlName="budgetPerDay" placeholder="No limit" />
          <mat-hint>Activities &amp; meals per person</mat-hint>
        </mat-form-field>
        <mat-form-field>
          <mat-label>Hotel budget per night (USD)</mat-label>
          <input matInput type="number" min="0" formControlName="hotelBudgetPerNight" placeholder="Any" />
          <mat-hint>Used when finding places to stay</mat-hint>
        </mat-form-field>
      </div>

      <div class="block">
        <mat-form-field class="full">
          <mat-label>Max travel from hotel to must-dos (min)</mat-label>
          <input matInput type="number" min="5" max="240" formControlName="maxTravelMinutes" placeholder="No limit" />
          <mat-hint>Limits travel time between your hotel and must-do stops when suggesting hotels.</mat-hint>
          @if (form.controls.maxTravelMinutes.invalid) {
            <mat-error>Enter a travel limit between 5 and 240 minutes.</mat-error>
          }
        </mat-form-field>
        <div class="presets" role="group" aria-label="Quick hotel travel time presets">
          <span class="preset-label">Quick pick:</span>
          @for (mins of maxTravelPresets; track mins) {
            <button type="button" class="chip" [class.active]="formValue().maxTravelMinutes === mins"
                    (click)="setMaxTravel(mins)">{{ mins }} min</button>
          }
          <button type="button" class="chip" [class.active]="formValue().maxTravelMinutes == null"
                  (click)="setMaxTravel(null)">Any</button>
        </div>
      </div>

      <div class="block">
        <div class="row times">
          <div class="tfield" [class.invalid]="activeHoursInvalid()">
            <span class="tlabel">Wake up</span>
            <app-time-field formControlName="activeStart" />
          </div>
          <div class="tfield" [class.invalid]="activeHoursInvalid()">
            <div class="tlabel-row">
              <span class="tlabel">Bedtime</span>
              @if (lateNightBedtime()) {
                <span class="next-day-badge">Next day</span>
              }
            </div>
            <app-time-field formControlName="activeEnd" />
          </div>
        </div>
        <div class="presets" role="group" aria-label="Quick bedtime presets">
          <span class="preset-label">Late night?</span>
          @for (preset of bedtimePresets; track preset.value) {
            <button type="button" class="chip" [class.active]="formValue().activeEnd === preset.value"
                    (click)="setBedtime(preset.value)">{{ preset.label }}</button>
          }
        </div>
        @if (activeHoursInvalid()) {
          <div class="field-error" role="alert">Bedtime must be after wake-up time, or between 12:00 AM and 3:00 AM (next day).</div>
        } @else {
          <div class="field-hint">Daily sightseeing window. Bedtimes from 12:00 AM – 3:00 AM count as next day.</div>
        }
      </div>

      <mat-form-field>
        <mat-label>Interests</mat-label>
        <mat-select multiple formControlName="interests">
          @for (i of interests; track i) { <mat-option [value]="i">{{ i }}</mat-option> }
        </mat-select>
      </mat-form-field>

      <div class="block">
        <mat-form-field class="full">
          <mat-label>Dietary needs</mat-label>
          <mat-select multiple formControlName="dietary">
            @for (d of dietary; track d) { <mat-option [value]="d">{{ d }}</mat-option> }
          </mat-select>
          <mat-hint>Merged across all travellers in your group.</mat-hint>
        </mat-form-field>
        <div class="custom-diet-row">
          <input #customDiet class="field grow" type="text" [value]="customDietaryDraft()"
                 (input)="customDietaryDraft.set(customDiet.value)"
                 (keydown.enter)="$event.preventDefault(); addCustomDietary()"
                 placeholder="Add other dietary need (e.g., shellfish allergy, dairy-free)"
                 aria-label="Add custom dietary need" />
          <button type="button" class="btn small" [disabled]="!customDietaryDraft().trim()" (click)="addCustomDietary()">Add</button>
        </div>
        @if (customDietary().length) {
          <div class="custom-chips" aria-label="Custom dietary needs">
            @for (item of customDietary(); track item) {
              <span class="custom-chip">
                {{ item }}
                <button type="button" class="chip-x" (click)="removeCustomDietary(item)" [attr.aria-label]="'Remove ' + item">×</button>
              </span>
            }
          </div>
        }
      </div>

      <div class="row">
        <mat-form-field>
          <mat-label>Activity level</mat-label>
          <mat-select formControlName="activityLevel">
            <mat-select-trigger>{{ selectedActivityLevel().short }}</mat-select-trigger>
            @for (opt of activityLevels; track opt.value) {
              <mat-option [value]="opt.value">
                <span class="opt-title">{{ opt.label }}</span>
                <span class="opt-desc"> — {{ opt.detail }}</span>
              </mat-option>
            }
          </mat-select>
          <mat-hint>{{ selectedActivityLevel().detail }}</mat-hint>
        </mat-form-field>

        <mat-form-field>
          <mat-label>Pace</mat-label>
          <mat-select formControlName="pace">
            <mat-select-trigger>{{ selectedPace().label }}</mat-select-trigger>
            @for (opt of paceOptions; track opt.value) {
              <mat-option [value]="opt.value">
                <span class="opt-title">{{ opt.label }}</span>
                <span class="opt-desc"> — {{ opt.detail }}</span>
              </mat-option>
            }
          </mat-select>
          <mat-hint>{{ selectedPace().detail }}</mat-hint>
        </mat-form-field>
      </div>

      <div class="actions">
        <button mat-flat-button type="submit" [disabled]="saving() || form.invalid">
          {{ saving() ? 'Saving…' : 'Save' }}
        </button>
        @if (justSaved()) {
          <a class="btn primary next-link" routerLink="/planner">Continue to Planner →</a>
        }
      </div>
    </form>`,
  styles: [`
    .form{max-width:620px;margin:28px auto 40px;padding:0 20px;display:flex;flex-direction:column;gap:8px}
    .head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:8px}
    .head a.btn{text-decoration:none;flex-shrink:0}
    .sub{margin:4px 0 0;font-size:13.5px;color:var(--muted)}
    .welcome{padding:10px 14px;margin-bottom:8px;border:1px solid var(--accent-soft);border-radius:10px;
             background:var(--accent-faint);color:var(--ink);font-size:13px}
    .row{display:flex;gap:12px;flex-wrap:wrap}.row>*{flex:1;min-width:220px}
    .block{display:flex;flex-direction:column;gap:6px;margin-bottom:10px}
    .full{width:100%}
    .presets{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
    .preset-label{font-size:12px;color:var(--muted);margin-right:2px}
    .chip{height:26px;padding:0 10px;border-radius:999px;border:1px solid var(--line);background:var(--card);
          color:var(--ink-2);font:500 12px var(--sans);cursor:pointer}
    .chip:hover{background:#f3efe8}
    .chip.active{background:var(--accent-faint);border-color:var(--accent);color:var(--accent);font-weight:600}
    .times{margin-bottom:2px}
    .tfield{display:flex;flex-direction:column;justify-content:center;gap:4px;min-height:68px;padding:8px 16px;box-sizing:border-box;
            background:var(--mat-form-field-filled-container-color, var(--mat-sys-surface-variant));
            border-radius:var(--mat-sys-corner-extra-small, 4px) var(--mat-sys-corner-extra-small, 4px) 0 0;
            border-bottom:1px solid var(--mat-form-field-filled-active-indicator-color, var(--mat-sys-on-surface-variant))}
    .tfield:hover{border-bottom-color:var(--mat-sys-on-surface)}
    .tfield:focus-within{border-bottom:2px solid var(--mat-sys-primary)}
    .tfield.invalid{border-bottom:2px solid #b00020}
    .tlabel-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
    .tlabel{font-size:12px;color:var(--mat-form-field-filled-label-text-color, var(--mat-sys-on-surface-variant))}
    .tfield:focus-within .tlabel{color:var(--mat-sys-primary)}
    .next-day-badge{padding:1px 7px;border-radius:999px;background:var(--accent-faint);color:var(--accent);
                    font-size:11px;font-weight:600}
    .field-hint{font-size:12px;color:var(--muted)}
    .field-error{font-size:12px;color:#b00020}
    .custom-diet-row{display:flex;gap:8px;align-items:center}
    .grow{flex:1}
    .custom-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
    .custom-chip{display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:999px;
                 background:var(--accent-faint);border:1px solid var(--accent-soft);font-size:12px;color:var(--ink)}
    .chip-x{border:0;background:transparent;color:var(--ink-2);cursor:pointer;font-size:14px;line-height:1;padding:0 2px}
    .chip-x:hover{color:var(--ink)}
    .opt-title{font-weight:500}.opt-desc{font-size:12px;color:var(--muted)}
    .actions{display:flex;align-items:center;gap:12px;margin-top:8px}
    .next-link{text-decoration:none;height:36px;padding:0 16px}`],
})
export class ProfilePage implements OnInit {
  private fb = inject(FormBuilder);
  private db = inject(Firestore);
  private auth = inject(AuthService);
  private snack = inject(MatSnackBar);
  private store = inject(TripStore);
  private repo = inject(TripRepo);
  private router = inject(Router);

  readonly interests = INTERESTS;
  readonly dietary = DIETARY;
  readonly maxTravelPresets = MAX_TRAVEL_PRESETS;
  readonly bedtimePresets = BEDTIME_PRESETS;
  readonly paceOptions = PACE_OPTIONS;
  readonly activityLevels = ACTIVITY_LEVEL_OPTIONS;

  saving = signal(false);
  firstTime = signal(this.store.profileSaved() === false);
  justSaved = signal(false);
  customDietary = signal<string[]>([]);
  customDietaryDraft = signal('');

  // Form fields with defaults for a new user
  form = this.fb.group({
    budgetPerDay: [null as number | null, Validators.min(0)],
    hotelBudgetPerNight: [null as number | null, Validators.min(0)],
    maxTravelMinutes: [null as number | null, [Validators.min(5), Validators.max(240)]],
    activeStart: ['08:00'],
    activeEnd: ['22:00'],
    interests: [[] as string[]],
    dietary: [[] as string[]],
    activityLevel: ['medium'],
    pace: ['balanced'],
  }, {
    validators: (control: AbstractControl): ValidationErrors | null => {
      const start = control.get('activeStart')?.value;
      const end = control.get('activeEnd')?.value;
      return typeof start === 'string' && typeof end === 'string' && isValidActiveHours(start, end)
        ? null
        : { activeHours: true };
    },
  });

  formValue = toSignal(this.form.valueChanges.pipe(map(() => this.form.getRawValue())), {
    initialValue: this.form.getRawValue(),
  });

  lateNightBedtime = computed(() => {
    const v = this.formValue();
    return !!v.activeStart && !!v.activeEnd && isLateNightEnd(v.activeStart, v.activeEnd);
  });

  activeHoursInvalid = computed(() => {
    const v = this.formValue();
    return !v.activeStart || !v.activeEnd || !isValidActiveHours(v.activeStart, v.activeEnd);
  });

  selectedPace = computed(() => {
    const value = this.formValue().pace;
    return this.paceOptions.find(o => o.value === value) ?? this.paceOptions[1];
  });

  selectedActivityLevel = computed(() => {
    const value = this.formValue().activityLevel;
    return this.activityLevels.find(o => o.value === value) ?? this.activityLevels[1];
  });

  // Load saved preferences into the form
  async ngOnInit() {
    const uid = this.auth.user()?.uid;
    if (!uid) return;
    const data = (await getDoc(doc(this.db, 'users', uid))).data();
    const saved = hasSavedPreferences(data);
    this.store.profileSaved.set(saved);
    this.firstTime.set(!saved);
    const p = data?.['preferences'] ?? {};
    const savedDietary: string[] = Array.isArray(p.dietary) ? p.dietary : [];
    const standardByLower = new Map(this.dietary.map(d => [d.toLowerCase(), d]));
    const presetSelected: string[] = [];
    const extras: string[] = [];
    for (const raw of savedDietary) {
      const trimmed = String(raw).trim();
      if (!trimmed) continue;
      const match = standardByLower.get(trimmed.toLowerCase());
      if (match) {
        if (!presetSelected.includes(match)) presetSelected.push(match);
      } else if (!extras.some(e => e.toLowerCase() === trimmed.toLowerCase())) {
        extras.push(trimmed);
      }
    }
    this.customDietary.set(extras);
    this.form.patchValue({
      budgetPerDay: p.budgetPerDay ?? null,
      hotelBudgetPerNight: p.hotelBudgetPerNight ?? null,
      maxTravelMinutes: p.maxTravelMinutes ?? null,
      activeStart: p.activeHours?.start ?? '08:00',
      activeEnd: p.activeHours?.end ?? '22:00',
      interests: p.interests ?? [],
      dietary: presetSelected,
      activityLevel: p.activityLevel ?? 'medium',
      pace: p.pace ?? 'balanced',
    });
  }

  setMaxTravel(minutes: number | null) {
    this.form.controls.maxTravelMinutes.setValue(minutes);
    this.form.controls.maxTravelMinutes.markAsDirty();
  }

  setBedtime(hhmm: string) {
    this.form.controls.activeEnd.setValue(hhmm);
    this.form.controls.activeEnd.markAsDirty();
  }

  addCustomDietary() {
    const entries = this.customDietaryDraft().split(',').map(s => s.trim()).filter(Boolean);
    if (!entries.length) return;
    const standardByLower = new Map(this.dietary.map(d => [d.toLowerCase(), d]));
    const selected = [...(this.form.controls.dietary.value ?? [])];
    const extras = [...this.customDietary()];
    let selectedChanged = false;
    for (const entry of entries) {
      const match = standardByLower.get(entry.toLowerCase());
      if (match) {
        if (!selected.includes(match)) {
          selected.push(match);
          selectedChanged = true;
        }
      } else if (!extras.some(e => e.toLowerCase() === entry.toLowerCase())) {
        extras.push(entry);
      }
    }
    if (selectedChanged) this.form.controls.dietary.setValue(selected);
    this.customDietary.set(extras);
    this.customDietaryDraft.set('');
  }

  removeCustomDietary(item: string) {
    this.customDietary.update(list => list.filter(d => d !== item));
  }

  // Validate with schema, then save to Firestore
  async save() {
    const uid = this.auth.user()?.uid;
    if (!uid || this.form.invalid) return;
    if (this.customDietaryDraft().trim()) this.addCustomDietary();
    const v = this.form.getRawValue();
    const combinedDietary = [...new Set([...(v.dietary ?? []), ...this.customDietary()])];
    const preferences = PreferencesSchema.parse({
      budgetPerDay: v.budgetPerDay ?? undefined,
      hotelBudgetPerNight: v.hotelBudgetPerNight ?? undefined,
      maxTravelMinutes: v.maxTravelMinutes != null ? Math.round(v.maxTravelMinutes) : undefined,
      activeHours: { start: v.activeStart, end: v.activeEnd },
      interests: v.interests,
      dietary: combinedDietary,
      activityLevel: v.activityLevel,
      pace: v.pace,
    });
    this.saving.set(true);
    try {
      await updateDoc(doc(this.db, 'users', uid), { preferences, preferencesSaved: true });
      this.store.profileSaved.set(true);
      this.firstTime.set(false);
      this.justSaved.set(true);
      const ref = this.snack.open('Preferences saved', 'Go to Planner', { duration: 4000 });
      ref.onAction().subscribe(() => this.router.navigate(['/planner']));
      // Refresh the open trip's group preferences so the panel and planner use the new values
      const tripId = this.store.activeTripId();
      if (tripId) await this.repo.loadGroupPrefs(tripId);
    } finally {
      this.saving.set(false);
    }
  }
}