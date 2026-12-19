import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError, PayloadBase64DecodeError, PayloadGzipDecodeError, PayloadValidationError } from '@iidx/shared';

import i18n, { ensureI18n } from '../i18n';
import { resolveErrorI18nSpec, resolveErrorMessage } from './error-i18n';

afterEach(() => vi.restoreAllMocks());

describe('resolveErrorI18nSpec', () => {
  it.each([new Error('Failed to fetch'), new Error('status 500'), new Error(''), 'raw error', null])(
    'uses the caller fallback without exposing %s', (error) => {
      expect(resolveErrorI18nSpec(error, 'error.description.generic')).toEqual({ key: 'error.description.generic' });
      expect(resolveErrorI18nSpec(error)).toEqual({ key: 'error.unknown' });
    },
  );

  it.each([
    [new PayloadBase64DecodeError(), 'error.import.url_invalid'],
    [new PayloadGzipDecodeError(), 'error.import.payload_invalid'],
    [new PayloadValidationError({ reason: 'UNSUPPORTED_VERSION' }), 'error.import.unsupported_version'],
    [new AppError('IMAGE_CANVAS_CONTEXT_UNAVAILABLE'), 'error.image.canvas_context_unavailable'],
    [new AppError('IMAGE_JPEG_ENCODE_FAILED'), 'error.image.jpeg_encode_failed'],
    [new DOMException('raw quota detail', 'QuotaExceededError'), 'error.storage.quota_exceeded'],
  ])('keeps the actionable mapping for %s', (error, key) => {
    expect(resolveErrorI18nSpec(error)).toEqual({ key });
  });

  it('offers a connection remedy when offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(resolveErrorI18nSpec(new Error('Failed to fetch'))).toEqual({ key: 'error.network.offline' });
  });

  it.each(['ja', 'en', 'ko'] as const)('translates safe fallbacks and image errors in %s', async language => {
    await ensureI18n(language);
    expect(resolveErrorMessage(i18n.t, new Error('Failed to fetch'), 'error.description.generic'))
      .toBe(i18n.t('error.description.generic'));
    const message = resolveErrorMessage(i18n.t, new AppError('IMAGE_JPEG_ENCODE_FAILED'));
    expect(message).not.toMatch(/JPEG|canvas|IMAGE_/);
    expect(message).not.toBe('error.image.jpeg_encode_failed');
    await ensureI18n('ja');
  });
});
