import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildScoreAttackAdminPath, buildScoreAttackResultsPath, captureScoreAttackAdminToken,
  matchScoreAttackAdminPath, matchScoreAttackResultsPath, readScoreAttackAdminToken, scoreAttackAdminTokenKey, writeScoreAttackAdminToken,
} from './score-attack-route';

beforeEach(() => { window.history.replaceState(null, '', '/'); sessionStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });

describe('Score Attack routes', () => {
  it('writes tokens without changing their bytes or another tournament credential', () => {
    writeScoreAttackAdminToken('id', 'sample+token');
    writeScoreAttackAdminToken('other', 'other-token');
    expect(readScoreAttackAdminToken('id')).toBe('sample+token');
    expect(readScoreAttackAdminToken('other')).toBe('other-token');
  });

  it.each(['', '   ', '\t\n'])('does not overwrite credentials with a blank token %j', (token) => {
    sessionStorage.setItem(scoreAttackAdminTokenKey('id'), 'existing-token');
    writeScoreAttackAdminToken('id', token);
    expect(readScoreAttackAdminToken('id')).toBe('existing-token');
    writeScoreAttackAdminToken('other', token);
    expect(readScoreAttackAdminToken('other')).toBeNull();
  });

  it('ignores token write failures when session storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage blocked'); });
    expect(() => writeScoreAttackAdminToken('id', 'token')).not.toThrow();
    expect(readScoreAttackAdminToken('id')).toBeNull();
  });

  it.each(['', '/app', '/app/'])('builds and matches paths under base %s', (base) => {
    const admin = buildScoreAttackAdminPath('id & 日本語', base);
    const results = buildScoreAttackResultsPath('id & 日本語', base);
    expect(matchScoreAttackAdminPath(admin, base)).toBe('id & 日本語');
    expect(matchScoreAttackResultsPath(`${results}/`, base)).toBe('id & 日本語');
    expect(matchScoreAttackResultsPath(admin, base)).toBeNull();
    expect(matchScoreAttackAdminPath(results, base)).toBeNull();
  });

  it.each(['/tournaments/new', '/import/confirm', '/tournaments//admin', '/tournaments/id/admin/extra',
    '/tournaments/%xx/admin', '/tournaments/../admin', '/other/tournaments/id/admin'])('does not match %s', (path) => {
    expect(matchScoreAttackAdminPath(path, '')).toBeNull();
  });

  it('does not match another deployment base', () => {
    expect(matchScoreAttackAdminPath('/app2/tournaments/id/admin', '/app')).toBeNull();
    expect(() => buildScoreAttackAdminPath('')).toThrow();
    expect(() => buildScoreAttackResultsPath('..')).toThrow();
  });

  it('stores the decoded token before immediately removing it from the URL', () => {
    const path = buildScoreAttackAdminPath('id');
    window.history.replaceState({ previous: true }, '', `${path}?view=all#token=sample%2Btoken&section=review`);
    const replace = vi.spyOn(window.history, 'replaceState');
    replace.mockImplementation((data, unused, url) => {
      expect(sessionStorage.getItem(scoreAttackAdminTokenKey('id'))).toBe('sample+token');
      expect(data).toBeNull();
      replace.mockRestore();
      window.history.replaceState(data, unused, url);
    });
    captureScoreAttackAdminToken();
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(`${path}?view=all#section=review`);
    expect(readScoreAttackAdminToken('id')).toBe('sample+token');
    expect(readScoreAttackAdminToken('other')).toBeNull();
    captureScoreAttackAdminToken();
    expect(readScoreAttackAdminToken('id')).toBe('sample+token');
  });

  it('removes tokens even when temporary storage is unavailable', () => {
    window.history.replaceState(null, '', `${buildScoreAttackAdminPath('id')}#token=sample`);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage blocked'); });
    captureScoreAttackAdminToken();
    expect(window.location.hash).toBe('');
    expect(readScoreAttackAdminToken('id')).toBeNull();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage blocked'); });
    expect(readScoreAttackAdminToken('id')).toBeNull();
  });

  it('leaves non-admin fragments alone and clears empty/duplicate token fields', () => {
    window.history.replaceState(null, '', `${buildScoreAttackResultsPath('id')}#token=sample`);
    captureScoreAttackAdminToken();
    expect(window.location.hash).toBe('#token=sample');
    expect(sessionStorage.length).toBe(0);
    window.history.replaceState(null, '', `${buildScoreAttackAdminPath('id')}#token=&token=sample`);
    captureScoreAttackAdminToken();
    expect(window.location.hash).toBe('');
  });
});
