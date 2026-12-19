import { describe, expect, it } from 'vitest';
import { songMasterResultKey } from './song-master-result';
import ja from '../i18n/locales/ja.json';
import en from '../i18n/locales/en.json';
import ko from '../i18n/locales/ko.json';

function flatten(value: object, prefix = ''): Record<string, string> {
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    const name = prefix ? `${prefix}.${key}` : key;
    return typeof item === 'string' ? [[name, item]] : Object.entries(flatten(item, name));
  }));
}

describe('song data display results', () => {
  it.each([
    [false, 'error', null, false, 'common.song_data.retry_initial'],
    [false, 'github_download', 'network_error', true, 'common.song_data.retry_cached'],
    [true, 'local_cache', 'network_error', true, 'common.song_data.retry_cached'],
    [false, 'github_download', 'schema_mismatch: 99', true, 'common.song_data.schema_mismatch'],
    [true, 'up_to_date', 'raw success detail', true, 'common.song_data.up_to_date'],
    [true, 'initial_download', null, false, 'common.song_master.updated'],
    [true, 'unknown', 'raw success detail', true, 'settings.song_data.result.success'],
  ] as const)('maps %s / %s to translated copy', (ok, source, message, saved, expected) => {
    expect(songMasterResultKey({ ok, source, message }, saved)).toBe(expected);
  });

  it.each([en, ko])('aligns settings/song update keys and named placeholders with ja', (locale) => {
    const select = (value: typeof ja) => flatten({ settings: value.settings, song_master: value.common.song_master, song_data: value.common.song_data });
    const source = select(ja);
    const translated = select(locale);
    expect(Object.keys(translated).sort()).toEqual(Object.keys(source).sort());
    for (const [key, text] of Object.entries(source)) {
      const placeholders = (s: string) => [...s.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1]).sort();
      expect(placeholders(translated[key]!)).toEqual(placeholders(text));
    }
  });
});
