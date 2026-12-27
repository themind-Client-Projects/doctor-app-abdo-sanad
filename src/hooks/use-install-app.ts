'use client';

import { useSyncExternalStore } from 'react';
import { cardIsResting, installWay, type InstallWay } from '@/lib/install-app';

interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface InstallState {
  way: InstallWay;
  /** The browser is ready to install from one press. */
  oneTap: boolean;
  /** Opened from its icon, or installed a moment ago: nothing left to offer. */
  installed: boolean;
  /** The card was closed recently. */
  resting: boolean;
}

const CLOSED_KEY = 'warid.install.closed-at';

let waiting: InstallEvent | null = null;
let state: InstallState | null = null;
const listeners = new Set<() => void>();

function update(change: Partial<InstallState>) {
  if (!state) return;
  state = { ...state, ...change };
  listeners.forEach((tell) => tell());
}

// Storage is refused in some private windows; the card then simply comes back.
function readClosedAt() {
  try {
    return localStorage.getItem(CLOSED_KEY);
  } catch {
    return null;
  }
}

// Read here rather than in an effect: the browser announces that it can install
// once per page load, and may do so before any component has mounted.
if (typeof window !== 'undefined') {
  state = {
    way: installWay(navigator.userAgent, navigator.maxTouchPoints),
    oneTap: false,
    installed:
      window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as { standalone?: boolean }).standalone === true,
    resting: cardIsResting(readClosedAt(), Date.now()),
  };
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    waiting = event as InstallEvent;
    update({ oneTap: true, installed: false });
  });
  window.addEventListener('appinstalled', () => {
    waiting = null;
    update({ oneTap: false, installed: true });
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Put the card away for a while. */
export function closeInstallCard() {
  try {
    localStorage.setItem(CLOSED_KEY, String(Date.now()));
  } catch {
    // Nothing to remember it with; it stays closed until the next visit.
  }
  update({ resting: true });
}

/** Ask the browser to install. False when it cannot, and steps are needed. */
export async function installNow(): Promise<boolean> {
  const event = waiting;
  if (!event) return false;
  // The browser accepts one answer per event and sends a new one if refused.
  waiting = null;
  update({ oneTap: false });
  await event.prompt();
  const { outcome } = await event.userChoice;
  if (outcome === 'dismissed') closeInstallCard();
  return true;
}

/** `null` while the server renders: only the browser knows any of this. */
export function useInstallApp(): InstallState | null {
  return useSyncExternalStore(subscribe, () => state, () => null);
}
