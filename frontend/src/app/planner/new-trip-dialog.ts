// planner/new-trip-dialog.ts
import { Component, computed, inject } from '@angular/core';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatChipsModule, MatChipInputEvent } from '@angular/material/chips';
import { MatButtonModule } from '@angular/material/button';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { ErrorStateMatcher, MAT_NATIVE_DATE_FORMATS, MatDateFormats, provideNativeDateAdapter } from '@angular/material/core';
import { COMMA, ENTER } from '@angular/cdk/keycodes';
import { differenceInCalendarDays, format, isValid } from 'date-fns';
import { map } from 'rxjs';

export const TRIP_DATE_FORMATS: MatDateFormats = {
  ...MAT_NATIVE_DATE_FORMATS,
  display: {
    ...MAT_NATIVE_DATE_FORMATS.display,
    dateInput: { month: 'short', day: 'numeric', year: 'numeric' },
  },
};

// Formatted answers/results from user input for questionnaire
export interface NewTripResult {
  name: string;
  destination: string;
  startDate: string;
  endDate: string;
  anchors: string[];
  memberEmails: string[];
}

function validTripRange(control: AbstractControl): ValidationErrors | null {
  const start = control.get('startDate')?.value;
  const end = control.get('endDate')?.value;
  if (!(start instanceof Date) || !isValid(start) || !(end instanceof Date) || !isValid(end)) {
    return null;
  }
  const days = differenceInCalendarDays(end, start) + 1;
  if (days < 1) return { dateOrder: true };
  if (days > 14) return { maxTripDays: true };
  return null;
}

// Starting questionnaire: initial trip information, must-dos (anchor events) and members, filled in when creating a trip
@Component({
  selector: 'app-new-trip-dialog',
  imports: [ReactiveFormsModule, MatDialogModule, MatFormFieldModule, MatInputModule, MatChipsModule, MatButtonModule, MatDatepickerModule],
  providers: [provideNativeDateAdapter(TRIP_DATE_FORMATS)],
  template: `
    <h2 mat-dialog-title>New Trip</h2>
    <form [formGroup]="form" mat-dialog-content class="form">
      <mat-form-field>
        <mat-label>Trip Name</mat-label>
        <input matInput formControlName="name" placeholder="e.g. Paris with Friends" />
      </mat-form-field>
      <mat-form-field>
        <mat-label>Destination</mat-label>
        <input matInput formControlName="destination" placeholder="e.g. Paris, France" />
      </mat-form-field>

      <mat-form-field class="dates">
        <mat-label>Trip dates</mat-label>
        <mat-date-range-input [rangePicker]="tripRangePicker">
          <input matStartDate formControlName="startDate" placeholder="Start date" (click)="tripRangePicker.open()" />
          <input matEndDate formControlName="endDate" placeholder="End date" [errorStateMatcher]="rangeErrorMatcher" (click)="tripRangePicker.open()" />
        </mat-date-range-input>
        <mat-datepicker-toggle matIconSuffix [for]="tripRangePicker" aria-label="Open calendar" />
        <mat-date-range-picker #tripRangePicker />
        @if (dateSummary(); as summary) {
          <mat-hint>{{ summary }}</mat-hint>
        } @else {
          <mat-hint>Click to pick start and end dates on the calendar (1–14 days)</mat-hint>
        }
        @if (form.hasError('dateOrder') || form.controls.endDate.hasError('matEndDateInvalid')) {
          <mat-error>End date must be on or after the start date.</mat-error>
        } @else if (form.hasError('maxTripDays')) {
          <mat-error>Trips can be 1–14 days long.</mat-error>
        }
      </mat-form-field>

      <mat-form-field>
        <mat-label>Must-do activities (anchors) — press Enter</mat-label>
        <mat-chip-grid #anchorGrid>
          @for (a of anchors; track a) { <mat-chip-row (removed)="anchors.splice($index,1)">{{ a }}</mat-chip-row> }
        </mat-chip-grid>
        <input [matChipInputFor]="anchorGrid" [matChipInputSeparatorKeyCodes]="sep" [matChipInputAddOnBlur]="true"
               (matChipInputTokenEnd)="add(anchors, $event)" />
      </mat-form-field>
      <mat-form-field>
        <mat-label>Members (emails) — press Enter</mat-label>
        <mat-chip-grid #memberGrid>
          @for (m of members; track m) { <mat-chip-row (removed)="members.splice($index,1)">{{ m }}</mat-chip-row> }
        </mat-chip-grid>
        <input [matChipInputFor]="memberGrid" [matChipInputSeparatorKeyCodes]="sep" [matChipInputAddOnBlur]="true"
               (matChipInputTokenEnd)="add(members, $event)" />
      </mat-form-field>
    </form>
    <div mat-dialog-actions align="end"> <!-- Cancel closes with no result -->
      <button mat-button mat-dialog-close>Cancel</button>
      <button mat-flat-button [disabled]="form.invalid" (click)="submit()">Create</button>
    </div>`,
  styles: [`.form{display:flex;flex-direction:column;gap:4px}.dates{width:100%}`],
})
export class NewTripDialog {
  private fb = inject(FormBuilder);
  private ref = inject(MatDialogRef<NewTripDialog>);
  sep = [ENTER, COMMA];
  anchors: string[] = [];
  members: string[] = [];

  // Required trip fields (Date objects for MatDateRangePicker; serialized to YYYY-MM-DD on submit)
  form = this.fb.group({
    name: this.fb.nonNullable.control('', Validators.required),
    destination: this.fb.nonNullable.control('', Validators.required),
    startDate: this.fb.control<Date | null>(null, Validators.required),
    endDate: this.fb.control<Date | null>(null, Validators.required),
  }, { validators: validTripRange });

  readonly rangeErrorMatcher: ErrorStateMatcher = {
    isErrorState: (control) => {
      const hasRangeError = this.form.hasError('dateOrder') || this.form.hasError('maxTripDays');
      const interacted = !!(control?.touched || control?.dirty || this.form.touched || this.form.dirty);
      return Boolean((control?.invalid || hasRangeError) && interacted);
    },
  };

  private formValue = toSignal(this.form.valueChanges.pipe(map(() => this.form.getRawValue())), {
    initialValue: this.form.getRawValue(),
  });

  dateSummary = computed(() => {
    const { startDate, endDate } = this.formValue();
    if (!(startDate instanceof Date) || !isValid(startDate) || !(endDate instanceof Date) || !isValid(endDate)) {
      return null;
    }
    const days = differenceInCalendarDays(endDate, startDate) + 1;
    if (days < 1 || days > 14) return null;
    if (days === 1) return `${format(startDate, 'EEE, MMM d, yyyy')} (1 day)`;
    return `${format(startDate, 'EEE, MMM d')} – ${format(endDate, 'EEE, MMM d, yyyy')} (${days} days)`;
  });

  // Add a typed value, then clear the input
  add(list: string[], e: MatChipInputEvent) {
    const v = (e.value || '').trim();
    if (v) list.push(v);
    e.chipInput.clear();
  }

  // Close the dialog and give YYYY-MM-DD dates + trip details to TripList
  submit() {
    if (this.form.invalid) return;
    const { name, destination, startDate, endDate } = this.form.getRawValue();
    if (!startDate || !endDate) return;
    const result: NewTripResult = {
      name: name.trim(),
      destination: destination.trim(),
      startDate: format(startDate, 'yyyy-MM-dd'),
      endDate: format(endDate, 'yyyy-MM-dd'),
      anchors: this.anchors,
      memberEmails: this.members,
    };
    this.ref.close(result);
  }
}