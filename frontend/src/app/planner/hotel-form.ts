import { Component, OnInit, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { HotelRequest } from '../core/models';

@Component({
  selector: 'app-hotel-form',
  imports: [FormsModule, MatButtonModule],
  template: `
    <section class="hotel-form" aria-label="Where you are staying">
      <div class="title">First, where will you stay?</div>
      <p class="hint">Each day starts and ends at your hotel, so pick one before choosing places.</p>
      @if (!booked()) {
        <div class="grid">
          <label>Budget per night (USD)
            <input type="number" min="0" name="budget" [(ngModel)]="budget" placeholder="Any" />
          </label>
          <label>Max travel to must-dos (min)
            <input type="number" min="5" max="240" name="travel" [(ngModel)]="maxTravel" placeholder="Any" />
          </label>
          <label>Type
            <select name="style" [(ngModel)]="style">
              <option value="any">Any</option>
              <option value="hotel">Hotel</option>
              <option value="boutique">Boutique</option>
              <option value="hostel">Hostel</option>
              <option value="apartment">Apartment</option>
              <option value="resort">Resort</option>
            </select>
          </label>
          <label class="wide">Preferred area
            <input name="area" [(ngModel)]="area" placeholder="e.g. near the old town, close to the metro" />
          </label>
          <label class="wide">Anything else?
            <input name="notes" [(ngModel)]="notes" placeholder="e.g. breakfast included, quiet, family room" />
          </label>
        </div>
        <div class="actions">
          <button mat-flat-button type="button" [disabled]="disabled()" (click)="find()">Find hotels</button>
          <button mat-button type="button" [disabled]="disabled()" (click)="booked.set(true)">I already booked</button>
          <button mat-button type="button" [disabled]="disabled()" (click)="skipped.emit()">Skip for now</button>
        </div>
      } @else {
        <div class="grid">
          <label class="wide">Hotel name
            <input name="bookedName" [(ngModel)]="bookedName" placeholder="Hotel name" />
          </label>
          <label class="wide">Address (optional)
            <input name="bookedAddress" [(ngModel)]="bookedAddress" placeholder="Street address" />
          </label>
        </div>
        <div class="actions">
          <button mat-flat-button type="button" [disabled]="disabled() || !bookedName.trim()" (click)="useBooked()">Use this hotel</button>
          <button mat-button type="button" [disabled]="disabled()" (click)="booked.set(false)">Back</button>
        </div>
      }
    </section>`,
  styles: [`
    .hotel-form{margin:0 24px 8px;padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
    .title{font-weight:600}.hint{font-size:13px;color:var(--muted);margin:2px 0 10px}
    .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px 12px}
    label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted)}
    .wide{grid-column:1/-1}
    input,select{font:14px var(--sans);color:var(--ink);padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--surface)}
    .actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}
  `],
})
export class HotelForm implements OnInit {
  readonly disabled = input(false);
  readonly defaults = input<Partial<HotelRequest>>({});
  readonly search = output<HotelRequest>();
  readonly bookedHotel = output<{ name: string; address: string }>();
  readonly skipped = output<void>();
  readonly booked = signal(false);
  budget: number | null = null;
  maxTravel: number | null = null;
  style: HotelRequest['style'] = 'any';
  area = '';
  notes = '';
  bookedName = '';
  bookedAddress = '';

  ngOnInit() {
    const d = this.defaults();
    this.budget = d.budgetPerNight ?? null;
    this.maxTravel = d.maxTravelMinutes ?? null;
    this.style = d.style ?? 'any';
    this.area = d.area ?? '';
    this.notes = d.notes ?? '';
  }

  find() {
    const number = (value: number | null, min: number, max: number) => {
      if (value == null || String(value) === '') return null;
      const n = Number(value);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
    };
    const travel = number(this.maxTravel, 5, 240);
    this.search.emit({ budgetPerNight: number(this.budget, 0, 100000), maxTravelMinutes: travel == null ? null : Math.round(travel),
                       area: this.area.trim(), style: this.style, notes: this.notes.trim() });
  }

  useBooked() {
    const name = this.bookedName.trim();
    if (name) this.bookedHotel.emit({ name, address: this.bookedAddress.trim() });
  }
}
