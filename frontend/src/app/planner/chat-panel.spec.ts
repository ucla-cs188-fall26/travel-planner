import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { MarkdownService, provideMarkdown } from 'ngx-markdown';
import { ChatPanel } from './chat-panel';
import { Api } from '../core/api';
import { MapsLoader } from '../core/maps-loader';
import { TripRepo } from '../core/trip-repo';
import { TripStore } from '../core/trip-store';
import { ChatResponse, Stop, Trip } from '../core/models';
import { CalendarPanel } from './calendar-panel';
import { ChangeLoop } from '../core/change-loop';
import { AuthService } from '../core/auth';
import { VoteService } from '../core/votes';

describe('Planner schedule integration', () => {
  // jsdom does not implement scrolling; the real chat scrolls when its DOM is rendered.
  beforeEach(() => Object.defineProperty(HTMLElement.prototype, 'scrollTo', { value: vi.fn(), configurable: true }));
  afterEach(() => Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo'));
  const stop: Stop = { id: 'museum', day: 1, title: 'Museum', start: '2026-11-20T10:00:00',
    end: '2026-11-20T11:00:00', place: { name: 'Museum' }, category: 'sight', locked: true };
  const trip: Trip = { id: 'trip', name: 'Paris', ownerId: 'user', memberIds: ['user'],
    startDate: '2026-11-20', endDate: '2026-11-20', status: 'gathering',
    details: { destination: 'Paris', hotelSkipped: true }, anchors: [], overrides: {}, stops: [] };
  let store: TripStore;
  let api: { chat: ReturnType<typeof vi.fn> };
  let repo: { updateTrip: ReturnType<typeof vi.fn>; saveMessage: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    api = { chat: vi.fn() };
    repo = { updateTrip: vi.fn().mockResolvedValue(undefined), saveMessage: vi.fn().mockResolvedValue(undefined) };
    TestBed.configureTestingModule({ imports: [ChatPanel], providers: [provideRouter([]), provideMarkdown(),
      { provide: Api, useValue: api }, { provide: TripRepo, useValue: repo },
      { provide: MapsLoader, useValue: { resolveStops: () => new Promise(() => {}), resolvePlace: () => new Promise(() => {}) } },
      { provide: ChangeLoop, useValue: { push: vi.fn() } },
      { provide: AuthService, useValue: { user: () => null } },
      { provide: VoteService, useValue: { polls: () => [], openCount: () => 0, vote: vi.fn() } },
    ] });
    store = TestBed.inject(TripStore);
    store.upsertTrip(structuredClone(trip));
    store.selectTrip(trip.id);
  });

  it('renders solver stops and saves them before Maps finishes', async () => {
    api.chat.mockResolvedValue({ status: 'ready', reply: 'Plan ready.', itinerary: [stop],
      extracted: { plannerConstraints: { version: 1 } }, warnings: ['Estimated times.'] } satisfies ChatResponse);
    const component = TestBed.createComponent(ChatPanel).componentInstance;
    await component.send('Please plan', { pace: 'relaxed' });
    expect(api.chat.mock.calls[0][0].trip.details.pace).toBe('relaxed');
    expect(store.stops()).toEqual([stop]);
    expect(store.activeTrip()?.status).toBe('planned');
    expect(store.activeTrip()?.details['plannerWarnings']).toEqual(['Estimated times.']);
    expect(repo.updateTrip).toHaveBeenCalledWith('trip', expect.objectContaining({ stops: [stop] }));
    expect(store.loading()).toBe(false);
    const calendarFixture = TestBed.createComponent(CalendarPanel);
    calendarFixture.detectChanges();
    expect(calendarFixture.componentInstance.dayStops()).toEqual([expect.objectContaining({
      id: stop.id, title: 'Museum', start: stop.start, end: stop.end, locked: true,
    })]);
  });

  it('retains the previous schedule when constraints conflict and shows the follow-up', async () => {
    store.patchActiveTrip({ stops: [stop], status: 'planned' });
    api.chat.mockResolvedValue({ status: 'gathering', reply: 'The budget conflicts with a required visit.',
      extracted: {}, warnings: [], question: { id: 'conflict', field: 'planningClarification',
        type: 'text', prompt: 'Which requirement can change?' } } satisfies ChatResponse);
    await TestBed.createComponent(ChatPanel).componentInstance.send('Lower the budget');
    expect(store.stops()).toEqual([stop]);
    expect(store.pendingQuestion()?.id).toBe('conflict');
    expect(store.messages().at(-1)?.text).toContain('budget conflicts');
  });

  it('offers the first itinerary without requiring a typed planning prompt', async () => {
    api.chat.mockResolvedValue({ status: 'ready', reply: 'Ready.', itinerary: [stop], extracted: {}, warnings: [] });
    const fixture = TestBed.createComponent(ChatPanel);
    fixture.detectChanges();
    const button = [...fixture.nativeElement.querySelectorAll('button')].find((b: any) =>
      b.textContent.includes('Suggest first itinerary')) as HTMLButtonElement;
    expect(button).toBeDefined();
    fixture.componentInstance.draft = 'Include French food.';
    button.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.chat).toHaveBeenCalledTimes(1);
    expect(api.chat.mock.calls[0][0]).toMatchObject({ trip: expect.objectContaining({ id: trip.id }) });
    expect(api.chat.mock.calls[0][0].message).toContain('before creating the schedule');
    expect(api.chat.mock.calls[0][0].message).toContain('Include French food.');
    expect(fixture.nativeElement.querySelector('.first-plan')).toBeNull();
  });

  it('hides the initial proposal CTA when a plan already exists', async () => {
    store.patchActiveTrip({ stops: [stop], status: 'planned' });
    const fixture = TestBed.createComponent(ChatPanel);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.first-plan')).toBeNull();
  });

  it('shows a prominent hero CTA on 0-stop trips and a getting-started guide when no trip is selected', () => {
    store.profileSaved.set(false);
    const fixture = TestBed.createComponent(ChatPanel);
    fixture.detectChanges();
    const hero = fixture.nativeElement.querySelector('.first-plan.hero') as HTMLElement | null;
    expect(hero).not.toBeNull();
    expect(hero?.textContent).toContain('Suggest first itinerary');
    expect(hero?.querySelector('a[href="/profile"]')).not.toBeNull();

    store.activeTripId.set(null);
    fixture.detectChanges();
    const empty = fixture.nativeElement.querySelector('.empty-card') as HTMLElement | null;
    expect(empty?.textContent).toContain('Plan your trip in 3 steps');
    expect(empty?.querySelector('a[href="/profile"]')).not.toBeNull();
  });

  it('prevents duplicate proposal requests while planning', async () => {
    api.chat.mockReturnValue(new Promise(() => {}));
    const fixture = TestBed.createComponent(ChatPanel);
    fixture.detectChanges();
    void fixture.componentInstance.suggestItinerary();
    void fixture.componentInstance.suggestItinerary();
    fixture.detectChanges();
    expect(api.chat).toHaveBeenCalledTimes(1);
    const button = fixture.nativeElement.querySelector('.first-plan button') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it('shows a pending response for a typed itinerary edit until the reply is ready', async () => {
    store.patchActiveTrip({ stops: [stop], status: 'planned' });
    let complete!: (response: ChatResponse) => void;
    api.chat.mockReturnValue(new Promise<ChatResponse>(resolve => { complete = resolve; }));
    const fixture = TestBed.createComponent(ChatPanel);
    const component = fixture.componentInstance;
    const send = vi.spyOn(component, 'send');
    component.draft = 'Please add Eiffel Tower';
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('.composer button') as HTMLButtonElement;
    button.click();
    fixture.detectChanges();
    await fixture.whenStable();

    const indicator = fixture.nativeElement.querySelector('.log [role="status"]') as HTMLElement;
    expect(indicator.textContent).toContain('Working on it');
    expect(indicator.querySelector('mat-spinner')).not.toBeNull();
    expect(indicator.previousElementSibling?.textContent).toContain('Please add Eiffel Tower');
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Working');
    await component.send('Please add Eiffel Tower');
    expect(api.chat).toHaveBeenCalledTimes(1);

    complete({ status: 'ready', reply: 'Added Eiffel Tower.', itinerary: [stop], extracted: {}, warnings: [] });
    await send.mock.results[0].value;
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.log [role="status"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('.log').textContent).toContain('Added Eiffel Tower.');
    expect(button.textContent?.trim()).toBe('Send');
  });

  it('clears the pending response on failure and shows it again when retrying', async () => {
    let fail!: (error: Error) => void;
    api.chat.mockReturnValueOnce(new Promise<ChatResponse>((_, reject) => { fail = reject; }));
    api.chat.mockResolvedValueOnce({ status: 'gathering', reply: 'Request handled.', extracted: {}, warnings: [] });
    const fixture = TestBed.createComponent(ChatPanel);
    const send = vi.spyOn(fixture.componentInstance, 'send');
    fixture.detectChanges();
    const pending = fixture.componentInstance.send('Please add Eiffel Tower');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.working')).not.toBeNull();

    fail(new Error('Planner unavailable.'));
    await pending;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.working')).toBeNull();
    expect(fixture.nativeElement.querySelector('.error').textContent).toContain('Planner unavailable.');
    expect(store.loading()).toBe(false);

    fixture.componentInstance.retry();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.working')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.error')).toBeNull();
    await send.mock.results[1].value;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.working')).toBeNull();
    expect(api.chat.mock.calls[1][0].message).toBe('Please add Eiffel Tower');
  });

  it('scrolls to the pending response when loading changes without a new message', async () => {
    const fixture = TestBed.createComponent(ChatPanel);
    fixture.detectChanges();
    await fixture.whenStable();
    const log = fixture.nativeElement.querySelector('.log') as HTMLElement;
    vi.mocked(log.scrollTo).mockClear();

    store.loading.set(true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(log.scrollTo).toHaveBeenCalledWith({ top: log.scrollHeight, behavior: 'smooth' });
    expect(fixture.nativeElement.querySelector('.working')).not.toBeNull();
  });

  it('scrolls again after an asynchronous reply finishes rendering its Markdown', async () => {
    let renderReply!: (html: string) => void;
    vi.spyOn(TestBed.inject(MarkdownService), 'parse').mockReturnValue(
      new Promise<string>(resolve => { renderReply = resolve; }));
    const fixture = TestBed.createComponent(ChatPanel);
    fixture.detectChanges();
    await fixture.whenStable();
    const log = fixture.nativeElement.querySelector('.log') as HTMLElement;
    Object.defineProperty(log, 'scrollHeight', {
      configurable: true, get: () => log.querySelector('markdown p') ? 1200 : 300,
    });

    store.addMessage({ id: 'reply', role: 'assistant', text: 'Eiffel Tower added.', createdAt: 1 });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(log.querySelector('markdown p')).toBeNull();
    vi.mocked(log.scrollTo).mockClear();

    renderReply('<p>Eiffel Tower added.</p>');
    await fixture.whenStable();
    expect(log.querySelector('markdown p')?.textContent).toBe('Eiffel Tower added.');
    expect(log.scrollTo).toHaveBeenLastCalledWith({ top: 1200, behavior: 'smooth' });
  });

  it('keeps an in-flight response attached to its original trip', async () => {
    let complete!: (response: ChatResponse) => void;
    api.chat.mockReturnValue(new Promise<ChatResponse>(resolve => { complete = resolve; }));
    const component = TestBed.createComponent(ChatPanel).componentInstance;
    const pending = component.send('Plan');
    store.upsertTrip({ ...trip, id: 'other' });
    store.selectTrip('other');
    complete({ status: 'ready', reply: 'Ready.', itinerary: [stop], extracted: {}, warnings: [] });
    await pending;
    expect(store.activeTrip()?.stops).toEqual([]);
    expect(store.trips().find(t => t.id === 'trip')?.stops).toEqual([stop]);
    expect(store.messages().some(m => m.role === 'assistant')).toBe(false);
  });

  it('shows place choices before scheduling and sends only the user-approved places', async () => {
    const suggestion = { id: 'park', title: 'Garden walk', place: { name: 'Garden' },
      reason: 'A quiet garden near your must-do museum.', durationMinutes: 60, costCents: 0 };
    const park: Stop = { ...stop, id: 'park', title: 'Garden walk', locked: false,
      start: '2026-11-20T12:00:00', end: '2026-11-20T13:00:00' };
    api.chat.mockResolvedValueOnce({ status: 'gathering', reply: 'Choose another place.', warnings: [],
      extracted: { pendingProposal: { id: 'proposal' } }, suggestions: [suggestion], proposalId: 'proposal', canSkipSuggestions: true });
    api.chat.mockResolvedValueOnce({ status: 'ready', reply: 'Plan ready.', warnings: [],
      extracted: { pendingProposal: null, acceptedSuggestionIds: ['park'] }, itinerary: [stop, park] });
    const fixture = TestBed.createComponent(ChatPanel);
    await fixture.componentInstance.suggestItinerary();
    fixture.detectChanges();
    expect(store.stops()).toEqual([]);
    expect(fixture.nativeElement.querySelector('.first-plan')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Garden walk');
    const checkbox = fixture.nativeElement.querySelector('app-place-suggestions input[type="checkbox"]') as HTMLInputElement;
    checkbox.click();
    fixture.detectChanges();
    const build = [...fixture.nativeElement.querySelectorAll('button')].find((b: any) =>
      b.textContent.includes('Build with selected places')) as HTMLButtonElement;
    expect(build.disabled).toBe(false);
    build.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.chat.mock.calls[1][0].suggestionDecision).toEqual({ proposalId: 'proposal', action: 'accept', acceptedIds: ['park'] });
    expect(store.stops().map(s => s.id)).toEqual(['museum', 'park']);
    expect(store.activeTrip()?.details['pendingProposal']).toBeNull();
    expect(checkbox.disabled).toBe(true);
    expect(repo.saveMessage).toHaveBeenCalledWith('trip', expect.objectContaining({ suggestions: [suggestion], proposalId: 'proposal' }));
  });

  it('asks where the group is staying first, prefills the limits and sends the single chosen hotel', async () => {
    store.patchActiveTrip({ details: { destination: 'Paris' }, anchors: ['Louvre'] });
    store.groupPrefs.set({ members: [], conflicts: [], merged: { interests: [], dietary: [], hotelBudgetPerNight: 220, maxTravelMinutes: 30 } });
    const hotel = { id: 'hotel-1', name: 'Hotel Lumen', place: { name: 'Hotel Lumen', lat: 48.86, lng: 2.33 }, area: 'Louvre',
      reason: 'Walkable to the museum.', nightlyCostCents: 21000, travel: [{ anchor: 'Louvre', minutes: 8, mode: 'WALK' as const }],
      longestTravelMinutes: 8, overBudget: false, overTravel: false };
    api.chat.mockResolvedValueOnce({ status: 'gathering', reply: 'Pick a hotel.', warnings: [], hotels: [hotel],
      hotelProposalId: 'hp', extracted: { pendingHotelProposal: { id: 'hp' } } });
    api.chat.mockResolvedValueOnce({ status: 'gathering', reply: 'Choose places.', warnings: [],
      extracted: { hotel: { id: 'hotel-1', name: 'Hotel Lumen', place: hotel.place }, pendingHotelProposal: null } });
    const fixture = TestBed.createComponent(ChatPanel);
    const component = fixture.componentInstance;
    await component.suggestItinerary();
    expect(api.chat).not.toHaveBeenCalled();
    expect(component.hotelFormOpen()).toBe(true);
    expect(component.hotelDefaults(store.activeTrip()!)).toMatchObject({ budgetPerNight: 220, maxTravelMinutes: 30 });
    await component.findHotels({ budgetPerNight: 220, maxTravelMinutes: 30, area: '', style: 'any', notes: '' });
    expect(api.chat.mock.calls[0][0].hotelRequest).toMatchObject({ budgetPerNight: 220, maxTravelMinutes: 30 });
    const offer = store.messages().at(-1)!;
    expect(component.activeHotelProposal(offer)).toBe(true);
    expect(offer.hotels?.[0].travel[0]).toEqual({ anchor: 'Louvre', minutes: 8, mode: 'WALK' });
    await component.pickHotel(offer, 'hotel-1');
    expect(api.chat.mock.calls[1][0].hotelDecision).toEqual({ proposalId: 'hp', hotelId: 'hotel-1' });
    expect(api.chat.mock.calls[1][0].message).toContain('before creating the schedule');
    expect(store.activeTrip()?.details['hotel']?.name).toBe('Hotel Lumen');
    expect(component.activeHotelProposal(offer)).toBe(false);
  });

  it('lets the group skip the hotel and continues with place suggestions', async () => {
    store.patchActiveTrip({ details: { destination: 'Paris' } });
    api.chat.mockResolvedValue({ status: 'gathering', reply: 'Choose places.', extracted: {}, warnings: [] });
    const component = TestBed.createComponent(ChatPanel).componentInstance;
    await component.suggestItinerary();
    await component.skipHotel();
    expect(store.activeTrip()?.details['hotelSkipped']).toBe(true);
    expect(api.chat).toHaveBeenCalledTimes(1);
    expect(api.chat.mock.calls[0][0].message).toContain('before creating the schedule');
  });

  it('does not accept a superseded place proposal', async () => {
    store.patchActiveTrip({ details: { ...trip.details, pendingProposal: { id: 'new' } } });
    const component = TestBed.createComponent(ChatPanel).componentInstance;
    await component.decideSuggestions({ id: 'old-message', role: 'assistant', text: 'Old choices',
      createdAt: 1, proposalId: 'old', suggestions: [], canSkipSuggestions: true }, []);
    expect(api.chat).not.toHaveBeenCalled();
  });
});
