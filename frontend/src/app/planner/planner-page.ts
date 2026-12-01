import { Component } from '@angular/core';
import { SplitComponent, SplitAreaComponent } from 'angular-split';
import { ChatPanel } from './chat-panel';
import { CalendarPanel } from './calendar-panel';
import { MapPanel } from './map-panel';

// planner area: chat in the middle; calendar over the map on the right.
@Component({
  selector: 'app-planner-page',
  imports: [SplitComponent, SplitAreaComponent, ChatPanel, CalendarPanel, MapPanel],
  template: `
    <as-split direction="horizontal" unit="percent" gutterSize="4">
      <as-split-area [size]="64" [minSize]="40"><app-chat-panel /></as-split-area>
      <as-split-area [size]="36" [minSize]="24" class="side">
        <as-split direction="vertical" unit="percent" gutterSize="4">
          <as-split-area [size]="56" [minSize]="30"><app-calendar-panel /></as-split-area>
          <as-split-area [size]="44" [minSize]="20"><app-map-panel /></as-split-area>
        </as-split>
      </as-split-area>
    </as-split>`,
  styles: [`
    :host{display:block;height:100%}
    as-split-area{display:flex;flex-direction:column;overflow:hidden}
    .side{border-left:1px solid var(--line);background:var(--surface)}
    :host ::ng-deep .as-split-gutter{background:var(--line) !important}
    :host ::ng-deep .as-split-gutter-icon{background-image:none !important}`],
})
export class PlannerPage {}
