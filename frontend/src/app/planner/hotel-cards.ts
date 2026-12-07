import { Component, input, output, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { MatButtonModule } from '@angular/material/button';
import { MatRadioModule } from '@angular/material/radio';
import { HotelSuggestion } from '../core/models';

const MODE_WORD: Record<string, string> = { WALK: 'walk', TRANSIT: 'transit', DRIVE: 'drive', BICYCLE: 'bike' };

@Component({
  selector: 'app-hotel-cards',
  imports: [DecimalPipe, MatButtonModule, MatRadioModule],
  template: `
    <section aria-label="Hotel options">
      <div class="heading">Places to stay</div>
      <p class="intro">Pick one. Each day of your itinerary will start and end here. Prices may be out of date, so check before booking.</p>
      <mat-radio-group class="hotels" [value]="selected()" (change)="selected.set($event.value)" [disabled]="!active() || disabled()"
                       aria-label="Choose a hotel">
        @for (hotel of hotels(); track hotel.id) {
          <div class="hotel" [class.selected]="selected() === hotel.id">
            <mat-radio-button [value]="hotel.id">{{ hotel.name }}</mat-radio-button>
            <div class="description">
              @if (hotel.area || hotel.place.address) {
                <div class="where">{{ hotel.area }}@if (hotel.area && hotel.place.address) { · }{{ hotel.place.address }}</div>
              }
              <p>{{ hotel.reason }}</p>
              <div class="meta">
                @if (hotel.nightlyCostCents) { ~USD {{ hotel.nightlyCostCents / 100 | number:'1.0-0' }}/night } @else { Price unknown }
                @if (hotel.longestTravelMinutes != null) { · Up to {{ hotel.longestTravelMinutes }} min to your must-dos }
              </div>
              @if (hotel.travel.length) {
                <ul class="travel">
                  @for (t of hotel.travel; track t.anchor) { <li>{{ t.anchor }}: {{ t.minutes }} min {{ modeWord(t.mode) }}</li> }
                </ul>
              } @else if (hasAnchors()) {
                <div class="meta">Travel times unavailable</div>
              }
              @if (hotel.overBudget || hotel.overTravel) {
                <div class="flags">
                  @if (hotel.overBudget) { <span class="flag">Over budget</span> }
                  @if (hotel.overTravel) { <span class="flag">Over travel limit</span> }
                </div>
              }
            </div>
          </div>
        }
      </mat-radio-group>
      @if (active()) {
        <div class="actions">
          <button mat-flat-button type="button" [disabled]="disabled() || !selected()" (click)="choose()">Stay here</button>
          <button mat-button type="button" [disabled]="disabled()" (click)="refresh.emit()">Show other hotels</button>
        </div>
      } @else { <div class="previous">Previous hotel options</div> }
    </section>`,
  styles: [`
    :host{display:block;margin-top:12px}.heading{font-weight:600}.intro{font-size:13px;color:#555;line-height:1.5}
    .hotels{display:grid;gap:10px}.hotel{border:1px solid #d5d8dc;border-radius:8px;padding:8px;background:#fff}
    .hotel.selected{border-color:#3d5a80;background:#f1f5fa}.description{padding:0 8px 8px 12px;font-size:13px}
    .description p{line-height:1.5;margin:6px 0}.where,.meta{color:#666}
    .travel{margin:6px 0 0;padding-left:18px;color:#555}.travel li{line-height:1.5}
    .flags{display:flex;gap:6px;margin-top:6px}.flag{padding:1px 8px;border-radius:999px;background:#fff4e5;color:#8a5a00;font-size:11px;font-weight:600}
    .actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:12px}.previous{color:#666;font-size:12px;margin-top:10px}
  `],
})
export class HotelCards {
  readonly hotels = input.required<HotelSuggestion[]>();
  readonly active = input(false);
  readonly disabled = input(false);
  readonly hasAnchors = input(false);
  readonly picked = output<string>();
  readonly refresh = output<void>();
  readonly selected = signal<string | null>(null);

  modeWord(mode: string) { return MODE_WORD[mode] ?? mode.toLowerCase(); }

  choose() {
    const id = this.selected();
    if (this.active() && !this.disabled() && id && this.hotels().some(h => h.id === id)) this.picked.emit(id);
  }
}
