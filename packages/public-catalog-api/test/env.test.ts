import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  parsePublicCatalogConfig,
  parseScoreAttackConfig,
  type PublicCatalogEnv,
  type ScoreAttackEnv,
} from '../src/env.js';

function createEnv(): ScoreAttackEnv {
  return {
    DB: {} as D1Database,
    ALLOWED_ORIGINS: 'https://example.com',
    RATE_LIMIT_SALT: 'test-rate-limit-salt',
    EVIDENCE_BUCKET: {} as R2Bucket,
    GEMINI_API_KEY: 'test-gemini-api-key',
    OCR_SIGNING_SECRET: 'test-ocr-signing-secret',
  };
}

describe('parseScoreAttackConfig', () => {
  it('parses explicit settings and trims surrounding whitespace', () => {
    const env = createEnv();
    env.GEMINI_API_KEY = ' test-gemini-api-key ';
    env.OCR_SIGNING_SECRET = ' test-ocr-signing-secret ';
    env.GEMINI_MODEL = ' gemini-test-model ';
    env.GEMINI_DECISION_MODEL = ' decision-test-model ';
    env.OCR_TIMEOUT_MS = ' 12000 ';

    expect(parseScoreAttackConfig(env)).toEqual({
      evidenceBucket: env.EVIDENCE_BUCKET,
      geminiApiKey: 'test-gemini-api-key',
      ocrSigningSecret: 'test-ocr-signing-secret',
      geminiModel: 'gemini-test-model',
      geminiDecisionModel: 'decision-test-model',
      ocrTimeoutMs: 12000,
    });
  });

  it('uses defaults when model and timeout are omitted', () => {
    expect(parseScoreAttackConfig(createEnv())).toMatchObject({
      geminiModel: 'gemini-3.5-flash-lite',
      geminiDecisionModel: 'gemini-decision-2',
      ocrTimeoutMs: 12000,
    });
  });

  it.each(['default', 'staging', 'production'])('keeps %s Wrangler OCR settings aligned with defaults', (name) => {
    const wrangler = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
    const vars = name === 'default' ? wrangler.vars : wrangler.env[name].vars;
    expect(vars).toMatchObject({ GEMINI_MODEL: 'gemini-3.5-flash-lite', OCR_TIMEOUT_MS: '12000' });
    expect(parseScoreAttackConfig({ ...createEnv(), ...vars })).toEqual(parseScoreAttackConfig(createEnv()));
  });

  it.each(['EVIDENCE_BUCKET', 'GEMINI_API_KEY', 'OCR_SIGNING_SECRET'] as const)(
    'rejects missing %s without disclosing secrets',
    (name) => {
      const env: PublicCatalogEnv = createEnv();
      delete env[name];
      expect(() => parseScoreAttackConfig(env)).toThrow(`${name} is required`);
    },
  );

  it.each(['GEMINI_API_KEY', 'OCR_SIGNING_SECRET'] as const)(
    'rejects blank %s',
    (name) => {
      const env = createEnv();
      env[name] = ' \t ';
      expect(() => parseScoreAttackConfig(env)).toThrow(`${name} is required`);
    },
  );

  it.each(['', ' ', '0', '-1', '1.5', 'NaN', 'Infinity', 'abc', '1e3', '0x10', '9007199254740992'])(
    'rejects invalid OCR_TIMEOUT_MS %j',
    (value) => {
      const env = createEnv();
      env.OCR_TIMEOUT_MS = value;
      expect(() => parseScoreAttackConfig(env)).toThrow(
        'OCR_TIMEOUT_MS must be a positive safe integer',
      );
    },
  );

  it('accepts the smallest positive timeout', () => {
    const env = createEnv();
    env.OCR_TIMEOUT_MS = '1';
    expect(parseScoreAttackConfig(env).ocrTimeoutMs).toBe(1);
  });

  it.each(['GEMINI_MODEL', 'GEMINI_DECISION_MODEL'] as const)('rejects explicitly blank %s', (key) => {
    const env = createEnv();
    env[key] = ' ';
    expect(() => parseScoreAttackConfig(env)).toThrow(`${key} must not be empty`);
  });

  it('keeps public catalog configuration usable without Score Attack bindings', () => {
    const env: PublicCatalogEnv = {
      DB: {} as D1Database,
      ALLOWED_ORIGINS: 'https://example.com',
      RATE_LIMIT_SALT: 'test-rate-limit-salt',
    };
    expect(parsePublicCatalogConfig(env)).toMatchObject({
      rateLimitSalt: 'test-rate-limit-salt',
      rateLimitMaxRequests: 10,
      rateLimitWindowSeconds: 3600,
    });
    expect(() => parseScoreAttackConfig(env)).toThrow('EVIDENCE_BUCKET is required');
  });
});
