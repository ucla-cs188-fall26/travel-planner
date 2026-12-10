import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SplitComponent, SplitAreaComponent } from 'angular-split';
import { TripStore } from '../core/trip-store';
import { ChatPanel } from './chat-panel';
import { CalendarPanel } from './calendar-panel';
import { MapPanel } from './map-panel';

// planner area: optional first-time profile banner, then chat in the middle and calendar over the map on the right.
@Component({
  selector: 'app-planner-page',
  imports: [RouterLink, SplitComponent, SplitAreaComponent, ChatPanel, CalendarPanel, MapPanel],
  template: `
    @if (showProfilePrompt()) {
      <aside class="onboard-banner" role="region" aria-label="First-time setup">
        <div class="onboard-copy">
          <span class="step-pill">Step 1</span>
          <div>
            <div class="onboard-title">Set up your travel profile first</div>
            <div class="onboard-desc">Save your budget, active hours, pace, interests, and dietary needs once so routed tailors every trip automatically.</div>
          </div>
        </div>
        <div class="onboard-actions">
          <a class="btn primary" routerLink="/profile">Complete Profile →</a>
          <button class="btn ghost small" type="button" (click)="dismissed.set(true)">Later</button>
        </div>
      </aside>
    }
    <as-split class="split" direction="horizontal" unit="percent" gutterSize="4">
      <as-split-area [size]="64" [minSize]="40"><app-chat-panel /></as-split-area>
      <as-split-area [size]="36" [minSize]="24" class="side">
        <as-split direction="vertical" unit="percent" gutterSize="4">
          <as-split-area [size]="56" [minSize]="30"><app-calendar-panel /></as-split-area>
          <as-split-area [size]="44" [minSize]="20"><app-map-panel /></as-split-area>
        </as-split>
      </as-split-area>
    </as-split>`,
  styles: [`
    :host{display:flex;flex-direction:column;height:100%;min-height:0}
    .onboard-banner{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px 16px;
                    padding:12px 20px;background:var(--accent-faint);border-bottom:1px solid var(--accent-soft);flex-shrink:0}
    .onboard-copy{display:flex;align-items:flex-start;gap:12px;min-width:0;flex:1}
    .step-pill{flex-shrink:0;margin-top:2px;padding:2px 8px;border-radius:999px;background:var(--accent);color:#fff;
               font-size:11px;font-weight:600;letter-spacing:.02em;text-transform:uppercase}
    .onboard-title{font-weight:600;color:var(--ink)}
    .onboard-desc{font-size:13px;color:var(--ink-2);margin-top:1px}
    .onboard-actions{display:flex;align-items:center;gap:8px;flex-shrink:0}
    .onboard-actions a.btn{text-decoration:none}
    .split{flex:1;min-height:0}
    as-split-area{display:flex;flex-direction:column;overflow:hidden}
    .side{border-left:1px solid var(--line);background:var(--surface)}
    :host ::ng-deep .as-split-gutter{background:var(--line) !important}
    :host ::ng-deep .as-split-gutter-icon{background-image:none !important}`],
})
export class PlannerPage {
  private store = inject(TripStore);
  dismissed = signal(false);
  showProfilePrompt = computed(() => this.store.profileSaved() === false && !this.dismissed());
}
