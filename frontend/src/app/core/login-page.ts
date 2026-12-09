import { Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from './auth';

// Landing page with brand mark and Google sign-in
@Component({
  selector: 'app-login-page',
  template: `
    <main class="page">
      <section class="card" aria-labelledby="login-heading">
        <div class="brand">
          <img
            class="logo"
            src="routed-logo.svg"
            alt="routed"
            width="181"
            height="44"
            fetchpriority="high"
          />
        </div>

        <div class="copy">
          <h1 id="login-heading">Plan your trip</h1>
          <p class="sub">Group travel planning built around everyone’s preferences.</p>
        </div>

        <div class="action">
          <button
            class="google-btn"
            type="button"
            [disabled]="signingIn()"
            [attr.aria-busy]="signingIn() ? 'true' : null"
            (click)="go()"
          >
            @if (signingIn()) {
              <span class="spinner" aria-hidden="true"></span>
              <span>Signing in…</span>
            } @else {
              <svg class="g-icon" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                <path fill="#4285F4" d="M17.64 9.205c0-.639-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615Z"/>
                <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18Z"/>
                <path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332Z"/>
                <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58Z"/>
              </svg>
              <span>Sign in with Google</span>
            }
          </button>

          @if (error()) {
            <div class="err" role="alert">
              <svg class="err-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="6.5" stroke="currentColor" stroke-width="1.35"/>
                <path d="M8 4.75v3.75M8 11.15v.1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
              </svg>
              <span>{{ error() }}</span>
            </div>
          }
        </div>
      </section>
    </main>`,
  styles: [`
    /* Hallmark · genre: editorial · tone: quiet-editorial · theme: routed warm-paper tokens
     * structural-fingerprint: centered paper sheet, left-aligned typographic lockup, hairline rule, single dark primary CTA
     * contrast: pass (40–41) · honest: pass (46) · chrome: pass (47) · tokens: pass (48) · mobile: pass (34, 49, 50–57)
     * pre-emit critique: P5 H5 E5 S5 R5 V4 */
    :host {
      --login-btn-hover: var(--navy);
      --login-btn-active: var(--ink);
      --login-shadow: 0 1px 2px rgb(29 35 41 / 0.04), 0 14px 36px rgb(29 35 41 / 0.06);
      --login-error: var(--mat-sys-error, #9b2626);
      --login-error-bg: var(--accent-faint);
      --login-error-line: var(--accent-soft);
      --space-2: 8px;
      --space-3: 12px;
      --space-4: 16px;
      --space-5: 20px;
      --space-6: 24px;
      --space-7: 28px;
      --space-8: 32px;
      --space-9: 36px;
      --space-10: 40px;
      --space-11: 44px;
      --space-12: 48px;
      --ease-out: cubic-bezier(0.16, 1, 0.3, 1);
      --dur-short: 160ms;
      display: block;
      height: 100%;
      overflow-y: auto;
      background: var(--bg);
      color: var(--ink);
    }

    .page {
      box-sizing: border-box;
      min-height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: var(--space-6) var(--space-4) var(--space-10);
    }

    .card {
      box-sizing: border-box;
      width: 100%;
      max-width: 400px;
      padding: var(--space-9) var(--space-6) var(--space-8);
      border-radius: var(--space-4);
      border: 1px solid var(--line);
      background: var(--surface);
      box-shadow: var(--login-shadow);
    }

    .brand {
      display: flex;
      align-items: center;
    }

    .logo {
      display: block;
      height: clamp(36px, 9vw, 44px);
      width: auto;
      max-width: 100%;
    }

    .copy {
      margin-top: var(--space-7);
    }

    h1 {
      margin: 0;
      min-width: 0;
      font-family: var(--serif);
      font-size: clamp(1.625rem, 4.5vw, 1.875rem);
      font-style: normal;
      font-weight: 600;
      line-height: 1.18;
      letter-spacing: -0.025em;
      color: var(--ink);
      overflow-wrap: anywhere;
    }

    .sub {
      margin: var(--space-2) 0 0;
      font-family: var(--sans);
      font-size: 0.9375rem;
      line-height: 1.55;
      color: var(--ink-2);
      text-wrap: balance;
    }

    .action {
      margin-top: var(--space-7);
      padding-top: var(--space-6);
      border-top: 1px solid var(--line-soft);
    }

    .google-btn {
      box-sizing: border-box;
      width: 100%;
      min-height: var(--space-12);
      padding: 0 var(--space-5);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: var(--space-3);
      border: 1px solid var(--ink);
      border-radius: 10px;
      background: var(--ink);
      color: var(--surface);
      font-family: var(--sans);
      font-size: 0.9375rem;
      font-weight: 500;
      line-height: 1;
      white-space: nowrap;
      cursor: pointer;
      transition:
        background-color var(--dur-short) var(--ease-out),
        border-color var(--dur-short) var(--ease-out);
    }

    @media (hover: hover) {
      .google-btn:hover:not(:disabled) {
        background: var(--login-btn-hover);
        border-color: var(--login-btn-hover);
      }
    }

    .google-btn:active:not(:disabled) {
      background: var(--login-btn-active);
      transform: translateY(1px);
    }

    .google-btn:focus {
      outline: none;
    }

    .google-btn:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 3px;
    }

    .google-btn:disabled {
      opacity: 0.72;
      cursor: wait;
      transform: none;
    }

    .g-icon {
      flex-shrink: 0;
      display: block;
    }

    .spinner {
      width: var(--space-4);
      height: var(--space-4);
      flex-shrink: 0;
      border: 2px solid currentColor;
      border-top-color: transparent;
      border-radius: 50%;
      animation: spin 700ms linear infinite;
    }

    @keyframes spin {
      to {
        transform: rotate(360deg);
      }
    }

    .err {
      margin-top: var(--space-4);
      padding: var(--space-3);
      display: flex;
      align-items: flex-start;
      gap: var(--space-2);
      border: 1px solid var(--login-error-line);
      border-radius: 10px;
      background: var(--login-error-bg);
      color: var(--login-error);
      font-family: var(--sans);
      font-size: 0.875rem;
      line-height: 1.45;
      overflow-wrap: anywhere;
    }

    .err-icon {
      flex-shrink: 0;
      margin-top: 2px;
    }

    @media (min-width: 26rem) {
      .page {
        padding: var(--space-8) var(--space-6) var(--space-12);
      }

      .card {
        padding: var(--space-11) var(--space-9) var(--space-9);
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .google-btn {
        transition: none;
      }

      .google-btn:active:not(:disabled) {
        transform: none;
      }

      .spinner {
        animation: none;
        border-top-color: currentColor;
        opacity: 0.6;
      }
    }
  `],
})
export class LoginPage {
  private auth = inject(AuthService);
  private router = inject(Router);
  error = signal<string | null>(null);
  signingIn = signal(false);

  // Sign in, then go to the planner
  async go() {
    if (this.signingIn()) return;
    this.error.set(null);
    this.signingIn.set(true);
    try {
      await this.auth.signIn();
      await this.router.navigate(['/planner']);
    } catch (e: unknown) {
      const err = e as { code?: string; message?: string } | null;
      if (err?.code === 'auth/popup-closed-by-user' || err?.code === 'auth/cancelled-popup-request') {
        return;
      }
      if (err?.code === 'auth/popup-blocked') {
        this.error.set('Sign-in popup was blocked. Allow popups for this site and try again.');
        return;
      }
      this.error.set(err?.message ?? 'Sign-in failed. Please try again.');
    } finally {
      this.signingIn.set(false);
    }
  }
}
