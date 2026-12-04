import { Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { AuthService } from './core/auth';
import { Sidebar } from './layout/side-bar';

// App shell: sidebar (app name, trips, user) on the left; Planner / Profile tabs and the page on the right.
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Sidebar],
  template: `
    @if (showShell()) {
      <div class="shell">
        <app-sidebar />
        <div class="main">
          <nav class="tabs">
            <a routerLink="/planner" routerLinkActive="on">Planner</a>
            <a routerLink="/profile" routerLinkActive="on">Profile</a>
            <a routerLink="/schedule" routerLinkActive="on">Schedule</a>
          </nav>
          <div class="page"><router-outlet /></div>
        </div>
      </div>
    } @else {
      <router-outlet />
    }`,
  styles: [`
    :host{display:block;height:100vh}
    .shell{display:flex;height:100%}
    app-sidebar{width:260px;flex-shrink:0}
    .main{flex:1;min-width:0;display:flex;flex-direction:column;background:var(--surface)}
    .tabs{display:flex;gap:4px;height:44px;align-items:flex-end;padding:0 16px;border-bottom:1px solid var(--line);flex-shrink:0}
    .tabs a{padding:10px 12px;color:var(--ink-2);text-decoration:none;font-weight:500;border-bottom:2px solid transparent;margin-bottom:-1px}
    .tabs a:hover{color:var(--ink)}
    .tabs a.on{color:var(--ink);border-bottom-color:var(--accent)}
    .page{flex:1;min-height:0;overflow:auto}`],
})
export class App {
  private auth = inject(AuthService);
  private router = inject(Router);

  // Current URL as a signal, so shell hides on /login
  private url = toSignal(
    this.router.events.pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd), map(e => e.urlAfterRedirects)),
    { initialValue: this.router.url },
  );

  showShell = computed(() => !!this.auth.user() && !this.url().startsWith('/login'));
}
