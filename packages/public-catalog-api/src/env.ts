export interface PublicCatalogEnv {
  DB: D1Database;
  ALLOWED_ORIGINS: string;
  RATE_LIMIT_SALT: string;
  RATE_LIMIT_MAX_REQUESTS?: string;
  RATE_LIMIT_WINDOW_SECONDS?: string;
  SA_OCR_RATE_LIMIT?: RateLimit;
  SA_SUBMISSIONS_RATE_LIMIT?: RateLimit;
  SA_TOURNAMENT_CREATE_RATE_LIMIT?: RateLimit;
  EVIDENCE_BUCKET?: R2Bucket;
  GEMINI_API_KEY?: string;
  OCR_SIGNING_SECRET?: string;
  GEMINI_MODEL?: string;
  GEMINI_DECISION_MODEL?: string;
  OCR_TIMEOUT_MS?: string;
}

export interface ScoreAttackEnv extends PublicCatalogEnv {
  EVIDENCE_BUCKET: R2Bucket;
  GEMINI_API_KEY: string;
  OCR_SIGNING_SECRET: string;
}

export interface ScoreAttackConfig {
  evidenceBucket: R2Bucket;
  geminiApiKey: string;
  ocrSigningSecret: string;
  geminiModel: string;
  geminiDecisionModel: string;
  ocrTimeoutMs: number;
}

export interface PublicCatalogConfig {
  allowedOrigins: Set<string>;
  rateLimitSalt: string;
  rateLimitMaxRequests: number;
  rateLimitWindowSeconds: number;
}

const DEFAULT_RATE_LIMIT_MAX_REQUESTS = 10;
const DEFAULT_RATE_LIMIT_WINDOW_SECONDS = 3600;

function parsePositiveInteger(
  value: string | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function normalizeOrigin(origin: string): string {
  const url = new URL(origin.trim());
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`unsupported origin protocol: ${url.protocol}`);
  }
  return url.origin;
}

function parseAllowedOrigins(value: string): Set<string> {
  const entries = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (entries.length === 0) {
    throw new Error('ALLOWED_ORIGINS must include at least one origin');
  }

  return new Set(entries.map(normalizeOrigin));
}

export function parsePublicCatalogConfig(env: PublicCatalogEnv): PublicCatalogConfig {
  const rateLimitSalt = env.RATE_LIMIT_SALT?.trim();
  if (!rateLimitSalt) {
    throw new Error('RATE_LIMIT_SALT is required');
  }

  return {
    allowedOrigins: parseAllowedOrigins(env.ALLOWED_ORIGINS),
    rateLimitSalt,
    rateLimitMaxRequests: parsePositiveInteger(
      env.RATE_LIMIT_MAX_REQUESTS,
      DEFAULT_RATE_LIMIT_MAX_REQUESTS,
      'RATE_LIMIT_MAX_REQUESTS',
    ),
    rateLimitWindowSeconds: parsePositiveInteger(
      env.RATE_LIMIT_WINDOW_SECONDS,
      DEFAULT_RATE_LIMIT_WINDOW_SECONDS,
      'RATE_LIMIT_WINDOW_SECONDS',
    ),
  };
}

export function parseScoreAttackConfig(env: PublicCatalogEnv): ScoreAttackConfig {
  if (!env.EVIDENCE_BUCKET) {
    throw new Error('EVIDENCE_BUCKET is required');
  }

  const geminiApiKey = env.GEMINI_API_KEY?.trim();
  if (!geminiApiKey) {
    throw new Error('GEMINI_API_KEY is required');
  }

  const ocrSigningSecret = env.OCR_SIGNING_SECRET?.trim();
  if (!ocrSigningSecret) {
    throw new Error('OCR_SIGNING_SECRET is required');
  }

  const geminiModel = env.GEMINI_MODEL?.trim() ?? 'gemini-3.5-flash-lite';
  if (!geminiModel) {
    throw new Error('GEMINI_MODEL must not be empty');
  }
  const geminiDecisionModel = env.GEMINI_DECISION_MODEL?.trim() ?? 'gemini-decision-2';
  if (!geminiDecisionModel) {
    throw new Error('GEMINI_DECISION_MODEL must not be empty');
  }

  const timeout = env.OCR_TIMEOUT_MS?.trim() ?? '12000';
  const ocrTimeoutMs = Number(timeout);
  if (!/^\d+$/.test(timeout) || !Number.isSafeInteger(ocrTimeoutMs) || ocrTimeoutMs <= 0) {
    throw new Error('OCR_TIMEOUT_MS must be a positive safe integer');
  }

  return {
    evidenceBucket: env.EVIDENCE_BUCKET,
    geminiApiKey,
    ocrSigningSecret,
    geminiModel,
    geminiDecisionModel,
    ocrTimeoutMs,
  };
}
