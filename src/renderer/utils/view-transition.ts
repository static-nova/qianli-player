import { ViewTransition, type ViewTransitionProps } from 'react';

// React also uses CSS.escape when measuring named boundaries.
export const SafeViewTransition =
  typeof document !== 'undefined' && typeof document.startViewTransition === 'function' &&
  typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? ViewTransition
    : ({ children }: ViewTransitionProps) => children;

export type NavTransitionType = 'nav-lateral' | 'nav-forward' | 'nav-back';
export type MorphArtworkRef = { uid: string; slot?: string } | null;

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
}

export function sanitizeViewTransitionToken(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9-]/gu, (c) => '_' + c.codePointAt(0)!.toString(16) + '_');
}

export function artworkName(ref: MorphArtworkRef, uid: string, slot?: string): string | undefined {
  return ref?.uid === uid && (slot === undefined || ref.slot === slot)
    ? 'glaze-art-' + sanitizeViewTransitionToken(uid)
    : undefined;
}

let appearanceSeq = 0;

// DOM-only change. A superseded transition may still invoke its update callback.
export function runThemeOrMaterialTransition(applyDomMutation: () => void): void {
  const seq = ++appearanceSeq;
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  const cleanup = () => {
    if (seq === appearanceSeq) root?.classList.remove('glaze-theme-transition');
  };
  if (!root || typeof document.startViewTransition !== 'function' || prefersReducedMotion()) {
    cleanup();
    applyDomMutation();
    return;
  }
  let applied = false;
  const update = () => {
    if (applied || seq !== appearanceSeq) return;
    applied = true;
    applyDomMutation();
  };
  const finish = () => {
    cleanup();
    update();
  };
  root.classList.add('glaze-theme-transition');
  try {
    const transition = document.startViewTransition(update);
    void transition.ready?.catch(() => {});
    void transition.finished.then(finish, finish);
  } catch {
    finish();
  }
}
