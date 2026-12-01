import { Component, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MatMenuModule } from '@angular/material/menu';
import { AuthService } from '../core/auth';
import { TripList } from '../planner/trip-list';

// Left sidebar: app name, the trip list, and the signed-in user with a Profile / Sign out menu
@Component({
  selector: 'app-sidebar',
  imports: [TripList, MatMenuModule, RouterLink],
  template: `
    <div class="brand"><span class="mark">T</span><span>Travel Planner</span></div>

    <app-trip-list class="trips" />

    @if (auth.user(); as u) {
      <button class="me" [matMenuTriggerFor]="menu">
        @if (u.photoURL) {
          <img class="avatar" [src]="u.photoURL" alt="" referrerpolicy="no-referrer" />
        } @else {
          <span class="avatar">{{ initials(u.displayName ?? u.email ?? '?') }}</span>
        }
        <span class="who">
          <span class="name">{{ u.displayName ?? u.email }}</span>
          @if (u.displayName && u.email) { <span class="sub">{{ u.email }}</span> }
        </span>
        <svg class="chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 4.5 6 1.5 9 4.5M3 7.5 6 10.5 9 7.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>
      <mat-menu #menu="matMenu" yPosition="above">
        <button mat-menu-item routerLink="/profile">Profile</button>
        <button mat-menu-item (click)="signOut()">Sign out</button>
      </mat-menu>
    }`,
  styles: [`
    :host{display:flex;flex-direction:column;height:100%;background:var(--sidebar);border-right:1px solid var(--line)}
    .brand{display:flex;align-items:center;gap:8px;padding:14px 16px 10px;font:600 17px var(--serif)}
    .mark{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:6px;background:var(--accent);color:#fff;font:700 12px var(--sans)}
    .trips{flex:1;min-height:0}
    .me{display:flex;align-items:center;gap:10px;margin:8px;padding:8px;border:0;border-radius:10px;background:transparent;cursor:pointer;text-align:left;color:var(--ink)}
    .me:hover{background:#e6e1d7}
    img.avatar{object-fit:cover}
    .who{flex:1;min-width:0;display:flex;flex-direction:column}
    .name{font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .sub{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .chev{color:var(--muted)}`],
})
export class Sidebar {
  auth = inject(AuthService);
  private router = inject(Router);

  initials(name: string): string {
    return name.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map(p => p[0]!.toUpperCase()).join('');
  }

  async signOut() {
    await this.auth.signOut();
    this.router.navigate(['/login']);
  }
}
