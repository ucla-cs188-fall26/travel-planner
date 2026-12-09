import { Component, ElementRef, afterRenderEffect, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MarkdownComponent } from 'ngx-markdown';
import { MatChipsModule } from '@angular/material/chips';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TripStore } from '../core/trip-store';
import { Api } from '../core/api';
import { TripRepo } from '../core/trip-repo';
import { MapsLoader } from '../core/maps-loader';
import { AuthService } from '../core/auth';
import { ComparisonCard } from './comparison-card';
import { ChatMessage, Hotel, HotelDecision, HotelRequest, Question, Stop, SuggestionDecision, Trip } from '../core/models';
import { GroupPrefsPanel } from './group-prefs-panel';
import { PlaceSuggestions } from './place-suggestions';
import { ChangeBanner } from './change-banner';
import { HotelForm } from './hotel-form';
import { HotelCards } from './hotel-cards';

// Center pane: trip title, group summary, and chat conversation
@Component({
  selector: 'app-chat-panel',
  imports: [FormsModule, RouterLink, MarkdownComponent, MatChipsModule, MatProgressSpinnerModule, ComparisonCard,
            GroupPrefsPanel, PlaceSuggestions, ChangeBanner, HotelForm, HotelCards],
  template: `
    @if (store.activeTrip(); as trip) {
      <header class="head">
        <h1>{{ trip.name }}</h1>
        @if (hotelOf(trip); as hotel) { <div class="stay">Staying at {{ hotel.name }}</div> }
      </header>
      <app-group-prefs-panel />

      <div class="log" #log> <!-- Message history -->
        @if (store.messages().length === 0) {
          @if (showFirstPlan(trip)) {
            <section class="first-plan hero" aria-label="Start your itinerary">
              <div class="hero-eyebrow">Next step</div>
              <h2 class="first-plan-title">Build your first itinerary</h2>
              <p class="first-plan-hint">
                We’ll pick a hotel, suggest places tailored to your group’s preferences, and schedule everything around your must-dos.
              </p>
              <ol class="hero-steps">
                <li><span>1</span> Choose where to stay</li>
                <li><span>2</span> Pick recommended places</li>
                <li><span>3</span> Review calendar &amp; map</li>
              </ol>
              <button class="btn primary cta" type="button" (click)="suggestItinerary()" [disabled]="store.loading()">
                {{ store.loading() ? 'Planning…' : 'Suggest first itinerary' }}
                @if (!store.loading()) { <span aria-hidden="true">→</span> }
              </button>
              <div class="hero-foot">
                @if (store.profileSaved() === false) {
                  Haven’t set your budget, pace, or active hours yet?
                  <a routerLink="/profile">Complete your Profile first</a>.
                } @else {
                  Want to include specific ideas? Type them in the box below before clicking.
                }
              </div>
            </section>
          } @else {
            <div class="hint">Tell the planner what your group wants, or use the controls below to keep planning.</div>
          }
        }
        @for (m of store.messages(); track m.id) {
          <div class="msg" [class.user]="m.role === 'user'">
            @if (m.role === 'user') {
              <span class="avatar">{{ userInitials() }}</span>
            } @else {
              <img class="bot" src="routed-mark.svg" alt="" />
            }
            <div class="content">
              <markdown class="md" [data]="m.text" (ready)="scrollToLatest()" />
              @if (m.suggestions?.length) {
                <app-place-suggestions [suggestions]="m.suggestions!" [active]="activeProposal(m)" [disabled]="store.loading()"
                                       [canSkip]="m.canSkipSuggestions ?? false" [editing]="trip.stops.length > 0"
                                       (accepted)="decideSuggestions(m, $event)" (skipped)="decideSuggestions(m, [])"
                                       (refresh)="suggestItinerary()" />
              }
              @if (m.hotels?.length) {
                <app-hotel-cards [hotels]="m.hotels!" [active]="activeHotelProposal(m)" [disabled]="store.loading()"
                                 [hasAnchors]="trip.anchors.length > 0"
                                 (picked)="pickHotel(m, $event)" (refresh)="hotelFormOpen.set(true)" />
              }
              @if (m.comparison) {
                <app-comparison-card [comparison]="m.comparison" [disabled]="store.loading()"
                                     (pick)="send('I pick: ' + $event)" />
              }
            </div>
          </div>
        }
        @if (store.loading()) {
          <div class="msg" role="status">
            <img class="bot" src="routed-mark.svg" alt="" />
            <div class="content working"><mat-spinner diameter="16" aria-hidden="true" /> Working on it…</div>
          </div>
        }
        @if (error()) { <div class="error">{{ error() }} <button class="btn small" (click)="retry()">Retry</button></div> }
      </div>

      @if (store.pendingQuestion(); as q) { <!-- LLM follow-up -->
        <div class="question">
          <div class="q-prompt">{{ q.prompt }}</div>
          @if (q.type === 'single_choice' || q.type === 'multi_choice') {
            <div class="q-row">
              <mat-chip-listbox [multiple]="q.type === 'multi_choice'" #chips>
                @for (o of q.options ?? []; track o) { <mat-chip-option [value]="o">{{ o }}</mat-chip-option> }
              </mat-chip-listbox>
              <button class="btn small primary" [disabled]="store.loading()" (click)="answer(q, chips.value)">Send</button>
            </div>
          }
        </div>
      }

      @if (hotelFormOpen() && needsHotel(trip)) {
        <app-hotel-form [disabled]="store.loading()" [defaults]="hotelDefaults(trip)" (search)="findHotels($event)"
                        (bookedHotel)="useBookedHotel($event)" (skipped)="skipHotel()" />
      }

      @if (showFirstPlan(trip) && store.messages().length > 0) {
        <div class="first-plan dock">
          <div>
            <div class="first-plan-title">Ready for your first itinerary?</div>
            <div class="first-plan-hint">Pick a hotel, choose suggested places, and build a schedule from your trip details.</div>
          </div>
          <button class="btn primary cta" type="button" (click)="suggestItinerary()" [disabled]="store.loading()">
            {{ store.loading() ? 'Planning…' : 'Suggest first itinerary' }}
            @if (!store.loading()) { <span aria-hidden="true">→</span> }
          </button>
        </div>
      }

      <app-change-banner />

      <form class="composer" (ngSubmit)="send(draft)">
        <textarea [(ngModel)]="draft" name="draft" rows="2" [placeholder]="placeholder"
                  (keydown.enter)="onEnter($event)"></textarea>
        <div class="foot">
          <span>{{ trip.stops.length ? 'Changes are proposed first. You confirm before the calendar and map update.' : 'Shift+Enter for a new line' }}</span>
          <button class="btn primary" type="submit" [disabled]="!draft.trim() || store.loading()">
            {{ store.loading() ? 'Working…' : 'Send' }}
          </button>
        </div>
      </form>
    } @else {
      <div class="empty-wrap">
        <section class="empty-card" aria-label="Getting started">
          <div class="hero-eyebrow">Getting started</div>
          <h2>Plan your trip in 3 steps</h2>
          <ol class="guide-steps">
            <li [class.done]="store.profileSaved() === true">
              <span class="num">{{ store.profileSaved() === true ? '✓' : '1' }}</span>
              <div>
                <div class="step-title">
                  Save your travel preferences
                  @if (store.profileSaved() === true) { <span class="done-tag">Done</span> }
                </div>
                <div class="step-desc">
                  Set your daily budget, active hours, pace, interests, and dietary needs in
                  <a routerLink="/profile">Profile</a>.
                </div>
              </div>
            </li>
            <li>
              <span class="num">2</span>
              <div>
                <div class="step-title">Create or select a trip</div>
                <div class="step-desc">Click <strong>+ New trip</strong> in the left sidebar and enter your destination, dates, and must-dos.</div>
              </div>
            </li>
            <li>
              <span class="num">3</span>
              <div>
                <div class="step-title">Suggest your first itinerary</div>
                <div class="step-desc">Pick a hotel, check the suggested places you like, and review the generated calendar &amp; map.</div>
              </div>
            </li>
          </ol>
          @if (store.profileSaved() === false) {
            <a class="btn primary cta" routerLink="/profile">Set up Profile first →</a>
          }
        </section>
      </div>
    }`,
  styles: [`
    :host{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--surface)}
    .head{padding:18px 24px 12px}
    .head h1{font-size:22px}
    .log{flex:1;min-height:0;overflow:auto;padding:8px 24px 16px;display:flex;flex-direction:column;gap:16px}
    .msg{display:flex;gap:12px;align-items:flex-start;flex-shrink:0}
    .bot{width:26px;height:26px;flex-shrink:0;box-sizing:border-box;padding:4px;border-radius:7px;background:var(--accent-faint);object-fit:contain}
    .content{flex:1;min-width:0;padding-top:3px;color:var(--ink)}
    .msg.user .content{color:var(--ink-2)}
    .working{display:flex;align-items:center;gap:8px;color:var(--muted)}
    .hint{color:var(--muted)}
    .error{display:flex;align-items:center;gap:8px;color:#b00020;font-size:13px}
    .question{margin:0 24px 8px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
    .q-prompt{font-weight:600;margin-bottom:6px}
    .q-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
    .stay{font-size:13px;color:var(--muted);margin-top:2px}
    .first-plan{border:1.5px solid var(--accent-soft);border-radius:14px;background:linear-gradient(135deg,var(--accent-faint) 0%,var(--card) 100%);
                box-shadow:0 4px 16px rgba(196,80,47,.08)}
    .first-plan.hero{margin:auto 0;padding:24px;display:flex;flex-direction:column;align-items:flex-start;gap:12px}
    .first-plan.dock{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin:0 24px 10px;padding:14px 18px}
    .hero-eyebrow{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--accent)}
    .first-plan-title{font-family:var(--serif);font-size:20px;font-weight:600;color:var(--ink)}
    .first-plan.dock .first-plan-title{font-size:16px}
    .first-plan-hint{font-size:13.5px;color:var(--ink-2);margin:0;line-height:1.5;max-width:520px}
    .hero-steps{display:flex;flex-wrap:wrap;gap:8px 16px;list-style:none;margin:2px 0 4px;padding:0;font-size:12.5px;color:var(--ink-2)}
    .hero-steps li{display:inline-flex;align-items:center;gap:6px}
    .hero-steps span{display:inline-flex;align-items:center;justify-content:center;width:19px;height:19px;border-radius:50%;
                     background:var(--card);border:1px solid var(--accent-soft);color:var(--accent);font-size:11px;font-weight:700}
    .cta{height:40px;padding:0 18px;font-size:14px;font-weight:600;border-radius:10px;text-decoration:none;
         box-shadow:0 2px 8px rgba(196,80,47,.22)}
    .hero-foot{font-size:12.5px;color:var(--muted)}
    .hero-foot a{color:var(--accent);font-weight:600}
    .composer{margin:0 24px 16px;border:1px solid var(--line);border-radius:12px;background:var(--card);padding:10px 12px 8px}
    .composer:focus-within{border-color:#cfc7b9}
    textarea{width:100%;box-sizing:border-box;resize:none;border:0;outline:0;background:transparent;font:14px/1.5 var(--sans);color:var(--ink)}
    .foot{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:4px}
    .foot span{font-size:12px;color:var(--muted)}
    .empty-wrap{flex:1;display:flex;align-items:center;justify-content:center;padding:24px}
    .empty-card{width:100%;max-width:480px;padding:24px 26px;border:1px solid var(--line);border-radius:14px;background:var(--card);
                display:flex;flex-direction:column;gap:12px;align-items:flex-start}
    .empty-card h2{font-size:21px}
    .guide-steps{list-style:none;margin:4px 0;padding:0;display:flex;flex-direction:column;gap:12px;width:100%}
    .guide-steps li{display:flex;align-items:flex-start;gap:12px}
    .guide-steps .num{flex-shrink:0;width:24px;height:24px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;
                      background:var(--accent-faint);color:var(--accent);font-size:12px;font-weight:700;margin-top:1px}
    .guide-steps li.done .num{background:#e4f3ec;color:var(--good)}
    .step-title{font-weight:600;color:var(--ink);display:flex;align-items:center;gap:6px}
    .done-tag{font-size:11px;font-weight:600;color:var(--good);background:#e4f3ec;padding:1px 7px;border-radius:999px}
    .step-desc{font-size:13px;color:var(--ink-2);margin-top:2px}
    .step-desc a{color:var(--accent);font-weight:600}`],
})
export class ChatPanel {
  store = inject(TripStore);
  private api = inject(Api);
  private repo = inject(TripRepo);
  private maps = inject(MapsLoader);
  private auth = inject(AuthService);
  private log = viewChild<ElementRef<HTMLDivElement>>('log');

  draft = '';
  error = signal<string | null>(null);
  hotelFormOpen = signal(false);
  private lastText = '';
  private lastDecision?: SuggestionDecision;
  private lastHotel?: { request?: HotelRequest; decision?: HotelDecision };
  private heldMessage: string | null = null;

  // Initials for the user's chat avatar
  userInitials = computed(() => {
    const u = this.auth.user();
    const name = u?.displayName ?? u?.email ?? '?';
    return name.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map(p => p[0]!.toUpperCase()).join('');
  });

  // Composer hint changes once there is an itinerary to edit
  readonly placeholder = 'Tell the planner what you want, or ask for a change…';

  constructor() {
    // Measure after the updated messages and controls have been rendered.
    afterRenderEffect(() => {
      this.store.messages();
      this.store.loading();
      this.store.pendingQuestion();
      this.store.preview();
      this.error();
      this.scrollToLatest();
    });
  }

  scrollToLatest() {
    const el = this.log()?.nativeElement;
    el?.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }

  // Send a chip answer; also stored directly under the question's field
  answer(q: Question, value: unknown) {
    const text = Array.isArray(value) ? value.join(', ') : String(value ?? '');
    if (text) this.send(text, { [q.field]: value });
  }

  retry() { this.send(this.lastText, {}, this.lastDecision, this.lastHotel); }

  hotelOf(trip: Trip): Hotel | null { return (trip.details['hotel'] as Hotel | undefined) ?? null; }

  showFirstPlan(trip: Trip): boolean {
    return trip.stops.length === 0 && !trip.details['pendingProposal']
      && !trip.details['pendingHotelProposal'] && !this.hotelFormOpen();
  }

  needsHotel(trip: Trip): boolean { return !trip.stops.length && !trip.details['hotel'] && !trip.details['hotelSkipped']; }

  hotelDefaults(trip: Trip): Partial<HotelRequest> {
    const merged = this.store.groupPrefs()?.merged;
    const saved = (trip.details['hotelPreferences'] ?? {}) as Partial<HotelRequest>;
    return { budgetPerNight: merged?.hotelBudgetPerNight ?? null, maxTravelMinutes: merged?.maxTravelMinutes ?? null, ...saved };
  }

  activeHotelProposal(message: ChatMessage): boolean {
    const trip = this.store.activeTrip();
    return !!message.hotelProposalId && !!trip && this.needsHotel(trip)
      && trip.details['pendingHotelProposal']?.id === message.hotelProposalId;
  }

  findHotels(request: HotelRequest) {
    const parts = [request.budgetPerNight != null ? `up to USD ${request.budgetPerNight} a night` : '',
      request.maxTravelMinutes != null ? `within ${request.maxTravelMinutes} min of our must-dos` : '',
      request.style !== 'any' ? request.style : '', request.area ? `near ${request.area}` : '', request.notes]
      .filter(Boolean);
    this.hotelFormOpen.set(false);
    return this.send(`Find places to stay${parts.length ? `: ${parts.join(', ')}` : ''}.`, {}, undefined, { request });
  }

  pickHotel(message: ChatMessage, hotelId: string) {
    if (!this.activeHotelProposal(message) || this.store.loading()) return;
    const hotel = message.hotels?.find(h => h.id === hotelId);
    if (!hotel) return;
    const next = this.heldMessage ?? this.firstSuggestionMessage('');
    return this.send(`I'll stay at ${hotel.name}. ${next}`, {}, undefined,
                     { decision: { proposalId: message.hotelProposalId!, hotelId } });
  }

  async useBookedHotel(booked: { name: string; address: string }) {
    const trip = this.store.activeTrip();
    if (!trip || !this.needsHotel(trip) || this.store.loading()) return;
    const hotel: Hotel = { id: 'booked', name: booked.name, booked: true,
                           place: booked.address ? { name: booked.name, address: booked.address } : { name: booked.name } };
    this.hotelFormOpen.set(false);
    await this.saveDetails(trip.id, { hotel, hotelSkipped: null, pendingHotelProposal: null });
    this.locateHotel(trip.id, hotel, String(trip.details['destination'] ?? ''));
    return this.continueAfterHotel();
  }

  async skipHotel() {
    const trip = this.store.activeTrip();
    if (!trip || !this.needsHotel(trip) || this.store.loading()) return;
    this.hotelFormOpen.set(false);
    await this.saveDetails(trip.id, { hotelSkipped: true, pendingHotelProposal: null });
    return this.continueAfterHotel();
  }

  private continueAfterHotel() {
    const text = this.heldMessage ?? this.firstSuggestionMessage('');
    this.heldMessage = null;
    return this.send(text);
  }

  private async saveDetails(tripId: string, patch: Record<string, unknown>) {
    const latest = this.store.trips().find(t => t.id === tripId);
    if (!latest) return;
    const details = { ...latest.details, ...patch };
    this.store.upsertTrip({ ...latest, details });
    await this.repo.updateTrip(tripId, { details });
  }

  private locateHotel(tripId: string, hotel: Hotel, destination: string) {
    const query = hotel.place.address ? `${hotel.name}, ${hotel.place.address}` : hotel.name;
    void Promise.resolve().then(() => this.maps.resolvePlace(query, destination)).then(async place => {
      const latest = this.store.trips().find(t => t.id === tripId);
      const current = latest?.details['hotel'] as Hotel | undefined;
      if (!place || !latest || !current || current.id !== hotel.id || current.name !== hotel.name) return;
      const details = { ...latest.details, hotel: { ...current,
        place: { ...place, name: current.name, address: place.address ?? current.place.address } } };
      this.store.upsertTrip({ ...latest, details });
      await this.repo.updateTrip(tripId, { details });
    }).catch(console.error);
  }

  private firstSuggestionMessage(preferences: string): string {
    return 'Please suggest additional places beyond my must-dos using the trip dates and group preferences already provided. '
      + 'Use reasonable defaults for missing optional preferences and explain your assumptions. '
      + 'Let me choose which suggested places to include before creating the schedule.'
      + (preferences ? ` Additional preferences: ${preferences}` : '');
  }

  // Enter sends the response
  onEnter(e: Event) {
    if ((e as KeyboardEvent).shiftKey) return;
    e.preventDefault();
    this.send(this.draft);
  }

  activeProposal(message: ChatMessage): boolean {
    const trip = this.store.activeTrip();
    return !!message.proposalId && trip?.details['pendingProposal']?.id === message.proposalId;
  }

  decideSuggestions(message: ChatMessage, acceptedIds: string[]) {
    const trip = this.store.activeTrip();
    if (!trip || !this.activeProposal(message) || this.store.loading() || (!acceptedIds.length && !message.canSkipSuggestions)) return;
    const chosen = message.suggestions?.filter(p => acceptedIds.includes(p.id)) ?? [];
    const decision: SuggestionDecision = { proposalId: message.proposalId!,
      action: acceptedIds.length ? 'accept' : 'skip', acceptedIds: chosen.map(p => p.id) };
    const editing = trip.stops.length > 0;
    const text = editing
      ? (chosen.length
          ? `Add ${chosen.map(p => p.title).join(', ')} to my itinerary.`
          : 'Skip these suggested places and keep my current itinerary.')
      : (chosen.length
          ? `Include ${chosen.map(p => p.title).join(', ')} alongside my must-dos and build the itinerary.`
          : 'Build the itinerary without these suggested extra places.');
    return this.send(text, {}, decision);
  }

  suggestItinerary() {
    const trip = this.store.activeTrip();
    if (!trip || this.store.loading()) return;
    const preferences = this.draft.trim();
    if (trip.stops.length) {
      return this.send('Please suggest different optional places to choose from as selectable cards instead of the previous suggestions.'
        + (preferences ? ` Additional preferences: ${preferences}` : ''));
    }
    return this.send(this.firstSuggestionMessage(preferences));
  }

  // Main traversal: save user message, call backend, store answers/itinerary, and save LLM message.
  // First itinerary is applied directly. Edit requests are shown as a proposal to confirm.
  async send(text: string, directAnswer: Record<string, unknown> = {}, suggestionDecision?: SuggestionDecision,
             hotel?: { request?: HotelRequest; decision?: HotelDecision }) {
    const trip = this.store.activeTrip();
    if (!trip || !text.trim() || this.store.loading()) return;
    if (!suggestionDecision && !hotel && this.needsHotel(trip)) {
      this.heldMessage = text;
      this.draft = '';
      this.hotelFormOpen.set(true);
      return;
    }
    this.lastText = text;
    this.lastDecision = suggestionDecision;
    this.lastHotel = hotel;
    this.draft = '';
    this.error.set(null);
    this.store.pendingQuestion.set(null);

    const userMsg: ChatMessage = { id: crypto.randomUUID(), role: 'user', text, createdAt: Date.now() };
    this.store.addMessage(userMsg);
    this.repo.saveMessage(trip.id, userMsg).catch(console.error);

    const editing = trip.stops.length > 0;
    this.store.loading.set(true);
    try {
      const res = await this.api.chat({
        message: text,
        trip: { ...trip, details: { ...trip.details, ...directAnswer } },
        groupPreferences: this.store.groupPrefs(),
        recentMessages: this.store.messages().slice(-10),
        suggestionDecision,
        hotelRequest: hotel?.request,
        hotelDecision: hotel?.decision,
      });

      // Answers and extracted facts are written to the trip
      const details = { ...trip.details, ...directAnswer, ...res.extracted };
      let patch: Partial<Trip> = { details, status: editing ? trip.status : res.status };
      let proposal: Stop[] | null = null;

      if (res.status === 'ready' && res.itinerary?.length) {
        if (editing) {
          proposal = this.keepKnownPlaces(trip.stops, res.itinerary);   // Confirm before applying
        } else {
          patch = { ...patch, stops: res.itinerary, status: 'planned',
                    details: { ...details, plannerWarnings: res.warnings } };
        }
      }
      // Responses always belong to the trip that sent them, even if the user switched trips.
      const current = this.store.trips().find(t => t.id === trip.id);
      const knownHotel = current?.details['hotel'] as Hotel | undefined;
      const sentHotel = patch.details?.['hotel'] as Hotel | undefined;
      if (knownHotel?.place.lat != null && sentHotel?.id === knownHotel.id && sentHotel.place.lat == null) {
        patch = { ...patch, details: { ...patch.details, hotel: knownHotel } };
      }
      if (current) this.store.upsertTrip({ ...current, ...patch });
      await this.repo.updateTrip(trip.id, patch);

      const botMsg: ChatMessage = {
        id: crypto.randomUUID(), role: 'assistant', text: res.reply,
        question: res.question ?? null, comparison: res.comparison ?? null, createdAt: Date.now(),
        suggestions: res.suggestions ?? [], proposalId: res.proposalId ?? null,
        canSkipSuggestions: res.canSkipSuggestions ?? false,
        hotels: res.hotels ?? [], hotelProposalId: res.hotelProposalId ?? null,
      };
      if (this.store.activeTripId() === trip.id) this.store.addMessage(botMsg);
      this.repo.saveMessage(trip.id, botMsg).catch(console.error);
      if (this.store.activeTripId() === trip.id) this.store.pendingQuestion.set(res.question ?? null);

      if (proposal) this.propose(trip.id, text, proposal, res.warnings);
      if (patch.stops) this.enrichFirstItinerary(trip.id, patch.stops, String(details['destination'] ?? ''));
      const chosen = res.extracted['hotel'] as Hotel | undefined;
      if (chosen) {
        this.heldMessage = null;
        if (chosen.place.lat == null) this.locateHotel(trip.id, chosen, String(details['destination'] ?? ''));
      }
    } catch (e: any) {
      this.error.set(e?.message ?? 'Something went wrong.');
    } finally {
      this.store.loading.set(false);
    }
  }

  // Show an edit as a preview (calendar + map + change card); nothing is saved until confirmed
  private propose(tripId: string, request: string, stops: Stop[], warnings: string[]) {
    const current = this.store.activeTrip();
    if (!current || current.id !== tripId) return;
    const before = new Map(current.stops.map(s => [s.id, s]));
    const notes = [...warnings];
    for (const s of stops) {
      const b = before.get(s.id);
      if (b?.locked && (b.start !== s.start || b.end !== s.end)) notes.push(`This moves “${b.title}”, one of your locked must-dos.`);
    }
    const short = request.length > 80 ? request.slice(0, 77) + '…' : request;
    const summary = `Based on: “${short}”`;
    this.store.showPreview(summary, stops, notes);

    // Fill in real coordinates for any new places, if the same proposal is still showing
    const shown = this.store.preview();
    void this.maps.resolveStops(stops, String(current.details['destination'] ?? '')).then(resolved => {
      if (this.store.activeTripId() !== tripId || this.store.preview() !== shown) return;
      this.store.showPreview(summary, resolved, notes);
    }).catch(console.error);
  }

  // Reuse the coordinates we already have for stops that stayed the same place
  private keepKnownPlaces(old: Stop[], next: Stop[]): Stop[] {
    const byId = new Map(old.map(s => [s.id, s]));
    return next.map(s => { const o = byId.get(s.id); return o && o.title === s.title ? { ...s, place: o.place } : s; });
  }

  // First itinerary: show it immediately, then add real coordinates in the background
  private enrichFirstItinerary(tripId: string, original: Stop[], destination: string) {
    void this.maps.resolveStops(original, destination).then(async stops => {
      const latest = this.store.trips().find(t => t.id === tripId);
      const sameSchedule = latest?.stops.length === original.length && latest.stops.every(s =>
        original.some(o => o.id === s.id && o.start === s.start && o.end === s.end));
      if (!latest || !sameSchedule) return;
      const places = new Map(stops.map(s => [s.id, s.place]));
      const enriched = latest.stops.map(s => ({ ...s, place: places.get(s.id) ?? s.place }));
      this.store.upsertTrip({ ...latest, stops: enriched });
      await this.repo.updateTrip(tripId, { stops: enriched });
    }).catch(console.error);
  }
}
