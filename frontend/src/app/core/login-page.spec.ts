import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { AuthService } from './auth';
import { LoginPage } from './login-page';

describe('LoginPage', () => {
  function setup(signInImpl: () => Promise<void> = () => Promise.resolve()) {
    const signIn = vi.fn(signInImpl);
    TestBed.configureTestingModule({
      imports: [LoginPage],
      providers: [provideRouter([]), { provide: AuthService, useValue: { signIn } }],
    });
    const fixture = TestBed.createComponent(LoginPage);
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    fixture.detectChanges();
    return { fixture, signIn, navigate };
  }

  it('renders the routed logo, heading, and Google sign-in button', () => {
    const { fixture } = setup();
    const el = fixture.nativeElement as HTMLElement;
    const logo = el.querySelector('img.logo') as HTMLImageElement | null;
    expect(logo).not.toBeNull();
    expect(logo?.getAttribute('src')).toBe('routed-logo.svg');
    expect(logo?.getAttribute('alt')).toBe('routed');
    expect(el.querySelector('h1')?.textContent).toContain('Plan your trip');
    expect(el.querySelector('button.google-btn')?.textContent).toContain('Sign in with Google');
  });

  it('shows loading state while signing in and navigates to /planner on success', async () => {
    let resolveSignIn!: () => void;
    const { fixture, signIn, navigate } = setup(
      () => new Promise<void>(resolve => { resolveSignIn = resolve; }),
    );
    const btn = fixture.nativeElement.querySelector('button.google-btn') as HTMLButtonElement;

    const clickPromise = fixture.componentInstance.go();
    fixture.detectChanges();
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toContain('Signing in');

    resolveSignIn();
    await clickPromise;
    fixture.detectChanges();

    expect(signIn).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(['/planner']);
    expect(btn.disabled).toBe(false);
  });

  it('ignores dismissed popup errors and displays other sign-in failures', async () => {
    const { fixture, signIn } = setup(() => Promise.reject({ code: 'auth/popup-closed-by-user' }));
    await fixture.componentInstance.go();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();

    signIn.mockRejectedValueOnce({ code: 'auth/popup-blocked' });
    await fixture.componentInstance.go();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('popup was blocked');
  });
});
