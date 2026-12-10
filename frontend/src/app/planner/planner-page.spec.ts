import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SplitAreaComponent, SplitComponent } from 'angular-split';
import { PlannerPage } from './planner-page';
import { ChatPanel } from './chat-panel';
import { CalendarPanel } from './calendar-panel';
import { MapPanel } from './map-panel';
import { TripStore } from '../core/trip-store';

@Component({ selector: 'app-chat-panel', template: '' })
class StubChatPanel {}

@Component({ selector: 'app-calendar-panel', template: '' })
class StubCalendarPanel {}

@Component({ selector: 'app-map-panel', template: '' })
class StubMapPanel {}

describe('PlannerPage onboarding banner', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [PlannerPage],
      providers: [provideRouter([])],
    });
    TestBed.overrideComponent(PlannerPage, {
      remove: { imports: [ChatPanel, CalendarPanel, MapPanel, SplitComponent, SplitAreaComponent] },
      add: { imports: [StubChatPanel, StubCalendarPanel, StubMapPanel, SplitComponent, SplitAreaComponent] },
    });
  });

  it('shows the first-time Profile banner when preferences are unsaved and hides on dismiss or save', () => {
    const store = TestBed.inject(TripStore);
    store.profileSaved.set(false);
    const fixture = TestBed.createComponent(PlannerPage);
    fixture.detectChanges();

    const banner = fixture.nativeElement.querySelector('.onboard-banner') as HTMLElement | null;
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('Set up your travel profile first');
    expect(banner?.querySelector('a[href="/profile"]')?.textContent).toContain('Complete Profile');

    const later = banner?.querySelector('button') as HTMLButtonElement;
    later.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.onboard-banner')).toBeNull();

    // Reset dismiss and mark profile saved -> stays hidden
    fixture.componentInstance.dismissed.set(false);
    store.profileSaved.set(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.onboard-banner')).toBeNull();
  });
});
