import { Injectable, signal } from '@angular/core';
import { ExplanationMode } from './models';

const MODES: ExplanationMode[] = ['none', 'reason', 'evidence'];
const STORAGE_KEY = 'routed.explanationMode';

function parse(value: string | null | undefined): ExplanationMode | null {
  return MODES.includes(value as ExplanationMode) ? value as ExplanationMode : null;
}

function fromUrl(): ExplanationMode | null {
  try { return parse(new URLSearchParams(globalThis.location?.search ?? '').get('explain')); } catch { return null; }
}

function fromStorage(): ExplanationMode | null {
  try { return parse(globalThis.localStorage?.getItem(STORAGE_KEY)); } catch { return null; }
}

function save(mode: ExplanationMode) {
  try { globalThis.localStorage?.setItem(STORAGE_KEY, mode); } catch { }
}

@Injectable({ providedIn: 'root' })
export class ExplanationModeService {
  readonly modes = MODES;
  private readonly current = signal<ExplanationMode>(this.initial());
  readonly mode = this.current.asReadonly();

  set(mode: ExplanationMode) {
    if (!parse(mode)) return;
    this.current.set(mode);
    save(mode);
  }

  private initial(): ExplanationMode {
    const url = fromUrl();
    if (url) { save(url); return url; }
    return fromStorage() ?? 'reason';
  }
}
