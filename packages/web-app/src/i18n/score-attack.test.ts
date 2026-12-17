import { describe, expect, it } from 'vitest';
import ja from './locales/ja.json';
import en from './locales/en.json';
import ko from './locales/ko.json';

function flatten(value: object, prefix = ''): Record<string, string> {
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    const name = prefix ? `${prefix}.${key}` : key;
    return typeof item === 'string' ? [[name, item]] : Object.entries(flatten(item, name));
  }));
}

describe('Score Attack translations', () => {
  const source = flatten({ score_attack: ja.score_attack, sa_ui: ja.sa_ui });
  it.each([['en', en], ['ko', ko]] as const)('keeps %s keys and named placeholders aligned with ja', (_lang, locale) => {
    const translated = flatten({ score_attack: locale.score_attack, sa_ui: locale.sa_ui });
    expect(Object.keys(translated).sort()).toEqual(Object.keys(source).sort());
    for (const [key, text] of Object.entries(source)) {
      const placeholders = (s: string) => [...s.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1]).sort();
      expect(placeholders(translated[key]!)).toEqual(placeholders(text));
    }
  });
  it.each([ja, en, ko])('keeps player-facing copy free of implementation vocabulary', (locale) => {
    for (const text of Object.values(flatten({ score_attack: locale.score_attack, sa_ui: locale.sa_ui }))) {
      expect(text).not.toMatch(/\b(?:D1|R2|WebP|UPSERT|OCR|browser_id|Web Share|OPFS|Tier|API|HTTP|JWT|404)\b|検算|第[1-3１-３](?:〜[1-3１-３])?ガード/);
    }
  });
});
