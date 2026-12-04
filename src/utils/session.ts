import { QuizState, SessionSummary } from '../types';

export const LEGACY_DEFAULT_SESSION_ID = 'default';

/**
 * Return local calendar date formatted as YYYY-MM-DD (avoids UTC day shifts around midnight).
 */
export function getTodayDateString(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Format a YYYY-MM-DD date string into a readable French label (e.g. "ven. 4 déc. 2026").
 */
export function formatSessionDateFr(dateStr?: string | null): string {
  if (!dateStr) return 'Date non définie';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return dateStr;
  const [, y, m, d] = match;
  const localDate = new Date(Number(y), Number(m) - 1, Number(d));
  if (Number.isNaN(localDate.getTime())) return dateStr;

  return localDate.toLocaleDateString('fr-FR', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * Format YYYY-MM-DD as DD/MM/YYYY for compact header badges.
 */
export function formatShortDateFr(dateStr?: string | null): string {
  if (!dateStr) return 'Sans date';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return dateStr;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

/**
 * Convert a location string to a clean URL-safe lowercase hyphenated slug (no underscores).
 */
export function slugifyLocation(location: string): string {
  return location
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

/**
 * Build a unique, URL-safe session ID from date + location.
 * Strictly uses [a-z0-9-] (never underscores or SQL LIKE wildcards).
 */
export function buildSessionId(
  sessionDate: string,
  sessionLocation: string,
  existingIds: Iterable<string> = []
): string {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(sessionDate)
    ? sessionDate
    : getTodayDateString();
  const locSlug = slugifyLocation(sessionLocation) || 'lieu';
  const baseId = `${safeDate}-${locSlug}`;

  const taken = new Set<string>(existingIds);
  if (!taken.has(baseId)) {
    return baseId;
  }

  let counter = 2;
  while (taken.has(`${baseId}-${counter}`)) {
    counter += 1;
  }
  return `${baseId}-${counter}`;
}

/**
 * Infer YYYY-MM-DD from session ID prefix or ISO updatedAt timestamp.
 */
export function inferDateFromSessionId(sessionId: string, updatedAt?: string): string {
  const prefixMatch = /^(\d{4}-\d{2}-\d{2})(?:-|$)/.exec(sessionId);
  if (prefixMatch) {
    return prefixMatch[1];
  }
  if (updatedAt) {
    const parsed = new Date(updatedAt);
    if (!Number.isNaN(parsed.getTime())) {
      return getTodayDateString(parsed);
    }
  }
  return getTodayDateString();
}

/**
 * Derive a clean human-readable location fallback from a session ID when state.sessionLocation is missing.
 */
export function inferLocationFromSessionId(sessionId: string): string {
  if (sessionId === LEGACY_DEFAULT_SESSION_ID) {
    return 'Session principale';
  }
  const withoutDate = sessionId.replace(/^\d{4}-\d{2}-\d{2}-?/, '');
  if (!withoutDate) return 'Lieu non précisé';
  return withoutDate
    .split('-')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/**
 * Normalize a QuizState object so session metadata is always populated consistently.
 */
export function normalizeSessionState(state: QuizState, sessionId: string): QuizState {
  return {
    ...state,
    sessionId,
    sessionDate:
      state.sessionDate ||
      (sessionId === LEGACY_DEFAULT_SESSION_ID ? '' : inferDateFromSessionId(sessionId)),
    sessionLocation: state.sessionLocation || inferLocationFromSessionId(sessionId),
  };
}

/**
 * Build a SessionSummary from a full QuizState.
 */
export function buildSummaryFromState(
  sessionId: string,
  state: QuizState,
  isLocalOnly = false
): SessionSummary {
  const updatedIso = state.lastUpdated
    ? new Date(state.lastUpdated).toISOString()
    : new Date().toISOString();

  return {
    id: sessionId,
    sessionDate: state.sessionDate || inferDateFromSessionId(sessionId, updatedIso),
    sessionLocation: state.sessionLocation || inferLocationFromSessionId(sessionId),
    eventTitle: state.eventTitle || 'QuizMaster Pro',
    eventSubtitle: state.eventSubtitle,
    currentRound: state.currentRound || 1,
    playerCount: state.players?.length || 4,
    updatedAt: updatedIso,
    isLocalOnly,
  };
}

/**
 * Read active session ID from URL query string (?session=...).
 */
export function getUrlSessionId(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('session');
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Build a shareable absolute URL for a specific view and session.
 */
export function buildAppUrl(options: {
  view?: 'control' | 'display' | 'dmx';
  sessionId?: string | null;
}): string {
  const url = new URL(window.location.href);
  url.hash = '';
  const params = new URLSearchParams();

  if (options.view && options.view !== 'control') {
    params.set('view', options.view);
  }
  if (options.sessionId) {
    params.set('session', options.sessionId);
  }

  const query = params.toString();
  return `${url.origin}${url.pathname}${query ? `?${query}` : ''}`;
}

/**
 * Update browser URL query parameter for ?session= without reloading the page.
 */
export function setUrlSessionParam(sessionId: string | null, replace = false): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (sessionId) {
    url.searchParams.set('session', sessionId);
  } else {
    url.searchParams.delete('session');
  }
  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  if (replace) {
    window.history.replaceState({}, '', nextUrl);
  } else {
    window.history.pushState({}, '', nextUrl);
  }
}
