import { describe, expect, it } from 'vitest';
import ja from './locales/ja.json';
import en from './locales/en.json';
import ko from './locales/ko.json';

function strings(value: Record<string, string | Record<string, string>>, parent = ''): Record<string, string> {
  return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
    const path = parent + key;
    return typeof child === 'string' ? [[path, child]] : Object.entries(strings(child, path + '.'));
  }));
}

const placeholders = (value: string) => [...value.matchAll(/\{\{(\w+)\}\}/g)].map(match => match[1]).sort();

describe('batch registration copy', () => {
  it.each([['ja', ja], ['en', en], ['ko', ko]] as const)('keeps user-facing copy aligned in %s', (_, locale) => {
    const reference = strings(ja.batch_register);
    const translated = strings(locale.batch_register);
    expect(Object.keys(translated).sort()).toEqual(Object.keys(reference).sort());
    for (const [path, value] of Object.entries(translated)) {
      expect(placeholders(value), path).toEqual(placeholders(reference[path]!));
      expect(value, path).not.toMatch(/\b(?:OCR|API|OPFS|PWA|HTTP|429|queue)\b|キュー|큐 처리/i);
    }
  });
});
