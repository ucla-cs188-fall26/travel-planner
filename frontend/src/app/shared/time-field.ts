import { Component, computed, forwardRef, input, model, signal } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';

const pad = (n: number) => String(n).padStart(2, '0');

// [hh]:[mm] [AM/PM] time field for time input
@Component({
  selector: 'app-time-field',
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => TimeField), multi: true }],
  template: `
    <span class="tf">
      <input #hh class="field num" [value]="hText()" [readonly]="off()" [class.bad]="hBad()"
             maxlength="2" inputmode="numeric" placeholder="hh" aria-label="Hour"
             (input)="typedHour(hh, mm)" (blur)="commit()" (keydown.enter)="$event.preventDefault(); commit()" />
      <span class="colon">:</span>
      <input #mm class="field num" [value]="mText()" [readonly]="off()" [class.bad]="mBad()"
             maxlength="2" inputmode="numeric" placeholder="mm" aria-label="Minute"
             (input)="typedMinute(mm)" (keydown.backspace)="backToHour(mm, hh)"
             (blur)="commit()" (keydown.enter)="$event.preventDefault(); commit()" />
      <select class="field" [disabled]="off()" (change)="setAp($any($event.target).value)" aria-label="AM or PM">
        <option value="AM" [selected]="ap() === 'AM'">AM</option>
        <option value="PM" [selected]="ap() === 'PM'">PM</option>
      </select>
    </span>`,
  styles: [`
    .tf{display:inline-flex;align-items:center;gap:3px}
    .num{width:36px;height:32px;padding:0 2px;text-align:center}
    .colon{color:var(--muted);font-weight:600}
    select{width:auto;height:32px;padding:0 4px;margin-left:3px}
    .bad{border-color:#b00020;color:#b00020}`],
})
export class TimeField implements ControlValueAccessor {
  value = model('09:00');
  readonly = input(false); 
  disabled = signal(false);
  off = computed(() => this.disabled() || this.readonly());

  // input typed into the text box
  private hDraft = signal<string | null>(null);
  private mDraft = signal<string | null>(null);
  hBad = signal(false);
  mBad = signal(false);

  private h24 = computed(() => Number(this.value().slice(0, 2)));
  private min = computed(() => Number(this.value().slice(3, 5)));
  ap = computed<'AM' | 'PM'>(() => this.h24() < 12 ? 'AM' : 'PM');
  hText = computed(() => this.hDraft() ?? String(this.h24() % 12 || 12));
  mText = computed(() => this.mDraft() ?? pad(this.min()));

  // Hour box: digits only, 1–12 
  typedHour(el: HTMLInputElement, next: HTMLInputElement) {
    const v = el.value.replace(/\D/g, '');
    el.value = v;
    this.hDraft.set(v);
    const h = Number(v), ok = v !== '' && h >= 1 && h <= 12;
    this.hBad.set(v !== '' && !ok);
    if (!ok) return;
    this.emit((h % 12) + (this.ap() === 'PM' ? 12 : 0), this.min());
    if (v.length === 2 || h > 1) { next.focus(); next.select(); }
  }

  // Minute box: digits only, 0–59
  typedMinute(el: HTMLInputElement) {
    const v = el.value.replace(/\D/g, '');
    el.value = v;
    this.mDraft.set(v);
    const m = Number(v), ok = v !== '' && m <= 59;
    this.mBad.set(v !== '' && !ok);
    if (ok) this.emit(this.h24(), m);
  }

  // Backspace in an empty minute box goes back to the hour
  backToHour(mm: HTMLInputElement, hh: HTMLInputElement) {
    if (mm.value === '') hh.focus();
  }

  // On blur or Enter, show the cleaned up value or retrieve the last valid time
  commit() {
    this.hDraft.set(null); this.mDraft.set(null);
    this.hBad.set(false); this.mBad.set(false);
    this.onTouched();
  }

  setAp(side: 'AM' | 'PM') { this.emit((this.h24() % 12) + (side === 'PM' ? 12 : 0), this.min()); }

  private emit(h24: number, m: number) {
    const v = `${pad(h24)}:${pad(m)}`;
    if (v === this.value()) return;
    this.value.set(v);
    this.onChange(v);
  }

  private onChange: (v: string) => void = () => {};
  private onTouched: () => void = () => {};
  writeValue(v: string | null) { if (v) this.value.set(v); }
  registerOnChange(fn: (v: string) => void) { this.onChange = fn; }
  registerOnTouched(fn: () => void) { this.onTouched = fn; }
  setDisabledState(d: boolean) { this.disabled.set(d); }
}