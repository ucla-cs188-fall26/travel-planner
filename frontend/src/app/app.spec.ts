import { TestBed } from '@angular/core/testing';
import { App } from './app';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { AuthService } from './core/auth';
import { TripRepo } from './core/trip-repo';

describe('App', () => {
  const user = signal<{ uid: string; displayName?: string; email?: string } | null>(null);

  beforeEach(async () => {
    user.set(null);
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { user, signOut: vi.fn() } },
        { provide: TripRepo, useValue: { loadTripContext: vi.fn(), createTrip: vi.fn(), updateTrip: vi.fn(), deleteTrip: vi.fn() } },
      ],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render the routed brand shell when signed in', async () => {
    user.set({ uid: 'u1', displayName: 'Alex' });
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    const logo = compiled.querySelector('.brand img.logo') as HTMLImageElement | null;
    expect(logo).not.toBeNull();
    expect(logo?.getAttribute('alt')).toBe('routed');
  });
});
