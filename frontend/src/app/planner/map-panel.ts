import { Component, computed, effect, inject, untracked, viewChild } from '@angular/core';
import { GoogleMap, MapAdvancedMarker, MapPolyline } from '@angular/google-maps';
import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import { TripStore } from '../core/trip-store';
import { TripRepo } from '../core/trip-repo';
import { MapsLoader } from '../core/maps-loader';
import { RoutesService, TravelMode } from '../core/routes';
import { environment } from '../../environments/environment';
import { Stop } from '../core/models';

const ACCENT = '#c4502f', NAVY = '#1e2a38';
const DAY_COLORS = [ACCENT, '#3d5a80', '#5f9a7e', '#6d597a', '#d79a2b', '#118ab2', '#9c4f7a'];   // Route color per day 

const fmtTime = (sec: number) => sec < 3600 ? `${Math.round(sec / 60)} min` : `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min`;
const fmtDist = (m: number) => `${(m / 1000).toFixed(1)} km`;
const MODE_WORD: Record<TravelMode, string> = { WALK: 'walking', DRIVE: 'driving', BICYCLE: 'cycling' };

// Bottom-right pane: Days filter, travel mode, numbered pins and street routes
@Component({
  selector: 'app-map-panel',
  imports: [GoogleMap, MapAdvancedMarker, MapPolyline],
  template: `
    <div class="bar">
      <div class="seg" aria-label="Days shown on the map">
        <button [class.on]="store.dayFilter() === null" (click)="store.dayFilter.set(null)">All days</button>
        <button [class.on]="store.dayFilter() !== null" [disabled]="selectedDayNum() === null"
                (click)="store.dayFilter.set(selectedDayNum())">{{ selectedDayLabel() }}</button>
      </div>
      <div class="seg" aria-label="Travel mode">
        <button [class.on]="routesSvc.mode() === 'WALK'" (click)="setMode('WALK')">Walk / Transit</button>
        <button [class.on]="routesSvc.mode() === 'DRIVE'" (click)="setMode('DRIVE')">Drive</button>
        <button [class.on]="routesSvc.mode() === 'BICYCLE'" (click)="setMode('BICYCLE')">Bike</button>
      </div>
    </div>

    @if (summaries().length) {
      <div class="summary">
        @for (s of summaries(); track s.day) { <span><b [style.color]="s.color">Day {{ s.day }}</b> {{ s.text }}</span> }
        @if (routesSvc.loading()) { <span class="quiet">Updating routes…</span> }
      </div>
    }

    @if (maps.ready()) {
      <google-map width="100%" height="100%" [options]="mapOptions">
        @for (r of lines(); track r.day) { <map-polyline [path]="r.path" [options]="r.options" /> }
        @for (m of markers(); track m.stop.id) {
          <map-advanced-marker [position]="m.pos" [title]="m.stop.title" [content]="m.el"
                               (mapClick)="store.selectedStopId.set(m.stop.id)" />
        }
        @if (hotelMarker(); as h) {
          <map-advanced-marker [position]="h.pos" [title]="h.title" [content]="h.el" [zIndex]="1000" />
        }
      </google-map>
    } @else {
      <div class="loading">Loading map…</div>
    }`,
  styles: [`
    :host{display:flex;flex-direction:column;height:100%;background:var(--surface)}
    .bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 12px}
    .summary{display:flex;gap:12px;flex-wrap:wrap;padding:0 12px 6px;font-size:12px;color:var(--ink-2)}
    .quiet{color:var(--muted)}
    google-map{flex:1;min-height:0;display:block}
    .loading{padding:24px;color:var(--muted)}`],
})
export class MapPanel {
  store = inject(TripStore);
  maps = inject(MapsLoader);
  routesSvc = inject(RoutesService);
  private repo = inject(TripRepo);
  private gmap = viewChild(GoogleMap);

  mapOptions: google.maps.MapOptions = { mapId: environment.googleMapId, disableDefaultUI: true, zoomControl: true };

  // Trip day number of the date chosen on the calendar (null if outside the trip)
  selectedDayNum = computed(() => {
    const t = this.store.activeTrip(), d = this.store.selectedDate();
    if (!t || !d || d < t.startDate || d > t.endDate) return null;
    return differenceInCalendarDays(parseISO(d), parseISO(t.startDate)) + 1;
  });
  selectedDayLabel = computed(() => { const d = this.store.selectedDate(); return d ? format(parseISO(d), 'EEE d') : 'Day'; });

  // Visible activity stops that have real coordinates (exclude auto-scheduled transit blocks)
  private located = computed(() =>
    this.store.visibleStops().filter(s => s.category !== 'transit' && s.place.lat != null && s.place.lng != null));

  // Rounded-square pins numbered within each day; the selected stop is highlighted
  markers = computed(() => {
    const sel = this.store.selectedStopId();
    const single = this.store.dayFilter() !== null;
    const count = new Map<number, number>();
    return [...this.located()].sort((a, b) => a.start.localeCompare(b.start)).map(stop => {
      const n = (count.get(stop.day) ?? 0) + 1;
      count.set(stop.day, n);
      const color = single ? ACCENT : DAY_COLORS[(stop.day - 1) % DAY_COLORS.length];
      return { stop, pos: { lat: stop.place.lat!, lng: stop.place.lng! }, el: this.pin(n, color, stop.id === sel) };
    });
  });

  hotelMarker = computed(() => {
    const hotel = this.routesSvc.hotel();
    return hotel ? { pos: { lat: hotel.place.lat!, lng: hotel.place.lng! }, title: hotel.name, el: this.pin('H', NAVY, false) } : null;
  });

  // One line per visible day: street route if computed, else a dashed straight line
  lines = computed(() => {
    const real = this.routesSvc.routes();
    const single = this.store.dayFilter() !== null;
    const byDay = new Map<number, Stop[]>();
    for (const s of this.located()) byDay.set(s.day, [...(byDay.get(s.day) ?? []), s]);
    return [...byDay.entries()].map(([day, stops]) => {
      const color = single ? ACCENT : DAY_COLORS[(day - 1) % DAY_COLORS.length];
      const route = real.get(day);
      const hotel = this.routesSvc.hotel();
      const base = hotel ? [{ lat: hotel.place.lat!, lng: hotel.place.lng! }] : [];
      const path = route
        ? route.path
        : [...base, ...[...stops].sort((a, b) => a.start.localeCompare(b.start)).map(s => ({ lat: s.place.lat!, lng: s.place.lng! })), ...base];
      const options: google.maps.PolylineOptions = route
        ? { strokeColor: color, strokeOpacity: 0.9, strokeWeight: 4 }
        : { strokeColor: color, strokeOpacity: 0,
            icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 0.8, scale: 3 }, offset: '0', repeat: '12px' }] };
      return { day, path, options };
    });
  });

  // Summary for mode of transportation status per day
  summaries = computed(() => {
    const filter = this.store.dayFilter();
    const mode = this.routesSvc.mode();
    const word = MODE_WORD[mode];
    return [...this.routesSvc.routes().values()]
      .filter(r => filter == null || r.day === filter)
      .sort((a, b) => a.day - b.day)
      .map(r => {
        const color = filter == null ? DAY_COLORS[(r.day - 1) % DAY_COLORS.length] : ACCENT;
        if (mode === 'WALK') {
          let walkSec = 0, transitSec = 0, meters = 0;
          for (const leg of r.legs) {
            const tr = this.routesSvc.transitBetween(r.day, leg.fromId, leg.toId)?.transit;
            if (tr) {
              transitSec += tr.durationMinutes * 60;
              meters += tr.distanceMeters ?? leg.meters;
            } else {
              walkSec += leg.seconds;
              meters += leg.meters;
            }
          }
          const parts: string[] = [];
          if (walkSec > 0) parts.push(`${fmtTime(walkSec)} ${transitSec > 0 ? 'walk' : 'walking'}`);
          if (transitSec > 0) parts.push(`${fmtTime(transitSec)} transit`);
          const timeText = parts.length ? parts.join(' · ') : `${fmtTime(r.seconds)} walking`;
          return { day: r.day, color, text: `${fmtDist(meters || r.meters)} · ${timeText}` };
        }
        return { day: r.day, color, text: `${fmtDist(r.meters)} · ${fmtTime(r.seconds)} ${word}` };
      });
  });

  constructor() {
    this.maps.load();

    // While showing one day, follow the day chosen on the calendar
    effect(() => {
      const n = this.selectedDayNum();
      untracked(() => { if (this.store.dayFilter() !== null) this.store.dayFilter.set(n); });
    });

    // Fit the map to the visible stops
    effect(() => {
      const pts = this.located();
      const hotel = this.routesSvc.hotel();
      const map = this.gmap()?.googleMap;
      if (!map || (pts.length === 0 && !hotel)) return;
      const bounds = new google.maps.LatLngBounds();
      pts.forEach(s => bounds.extend({ lat: s.place.lat!, lng: s.place.lng! }));
      if (hotel) bounds.extend({ lat: hotel.place.lat!, lng: hotel.place.lng! });
      map.fitBounds(bounds, 40);
    });

    // Pan to the selected stop
    effect(() => {
      const s = this.store.selectedStop();
      const map = this.gmap()?.googleMap;
      if (map && s?.place.lat != null && s.place.lng != null) map.panTo({ lat: s.place.lat, lng: s.place.lng });
    });
  }

  // Save the travel mode on the trip so the whole group sees the same routes
  async setMode(mode: TravelMode) {
    const t = this.store.activeTrip();
    if (!t || mode === this.routesSvc.mode()) return;
    const details = { ...t.details, travelMode: mode };
    this.store.patchActiveTrip({ details });
    await this.repo.updateTrip(t.id, { details });
  }

  // Small rounded-square pin with its number
  private pin(n: number | string, color: string, selected: boolean): HTMLElement {
    const el = document.createElement('div');
    const size = selected ? 24 : 18;
    el.textContent = String(n);
    el.style.cssText = `width:${size}px;height:${size}px;border-radius:5px;background:${color};
      color:#fff;display:flex;align-items:center;justify-content:center;font:600 ${selected ? 12 : 10}px Inter,system-ui,sans-serif;
      border:2px solid ${selected ? NAVY : '#fff'};box-shadow:0 1px 3px rgba(0,0,0,.3)`;
    return el;
  }
}
