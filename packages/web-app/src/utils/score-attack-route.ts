import { HOME_PATH } from './payload-url';

const BASE_PATH = HOME_PATH.replace(/\/$/, '');

function matchPath(pathname: string, suffix: 'admin' | 'results', basePath: string): string | null {
  const prefix = `${basePath.replace(/\/$/, '')}/tournaments/`;
  if (!pathname.startsWith(prefix)) return null;
  const match = /^([^/]+)\/(admin|results)\/?$/.exec(pathname.slice(prefix.length));
  if (!match || match[2] !== suffix) return null;
  try {
    const id = decodeURIComponent(match[1]!);
    return id.trim() && id !== '.' && id !== '..' ? id : null;
  } catch { return null; }
}

export function matchScoreAttackAdminPath(pathname: string, basePath = BASE_PATH): string | null {
  return matchPath(pathname, 'admin', basePath);
}

export function matchScoreAttackResultsPath(pathname: string, basePath = BASE_PATH): string | null {
  return matchPath(pathname, 'results', basePath);
}

function buildPath(id: string, suffix: string, basePath: string): string {
  if (!id.trim() || id === '.' || id === '..') throw new Error('A tournament id is required.');
  return `${basePath.replace(/\/$/, '')}/tournaments/${encodeURIComponent(id)}/${suffix}`;
}

export function buildScoreAttackAdminPath(id: string, basePath = BASE_PATH): string {
  return buildPath(id, 'admin', basePath);
}

export function buildScoreAttackResultsPath(id: string, basePath = BASE_PATH): string {
  return buildPath(id, 'results', basePath);
}

export function scoreAttackAdminTokenKey(tournamentId: string): string {
  return `iidx:sa:admin-token:${tournamentId}`;
}

/** Also runs before asynchronous startup so fragments cannot survive a COI reload. */
export function captureScoreAttackAdminToken(): void {
  if (typeof window === 'undefined') return;
  const id = matchScoreAttackAdminPath(window.location.pathname);
  if (!id) return;
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  if (!fragment.has('token')) return;
  const token = fragment.get('token');
  try {
    if (token) window.sessionStorage.setItem(scoreAttackAdminTokenKey(id), token);
  } catch {
    // The placeholder reports missing credentials; never retain secrets in the URL.
  } finally {
    fragment.delete('token');
    const remaining = fragment.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${remaining ? `#${remaining}` : ''}`);
  }
}

export function readScoreAttackAdminToken(tournamentId: string): string | null {
  try { return window.sessionStorage.getItem(scoreAttackAdminTokenKey(tournamentId)); } catch { return null; }
}

export function writeScoreAttackAdminToken(tournamentId: string, token: string): void {
  if (!token.trim()) return;
  try { window.sessionStorage.setItem(scoreAttackAdminTokenKey(tournamentId), token); } catch { /* Storage may be blocked. */ }
}
