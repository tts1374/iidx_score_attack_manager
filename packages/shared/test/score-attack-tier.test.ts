import { describe, it, expect } from 'vitest';
import { classifyScoreAttackOcrTier, type OcrResult } from '../src/score-attack.js';
const valid: Extract<OcrResult, { ocrStatus: 'verified' | 'mismatch' }> = { ocrStatus: 'verified', verified: true, extracted: { exScore: 100, missCount: 2, judge: { pgreat: 50, great: 0, bad: 1, poor: 1 }, detectedSide: '1P', detectedEnv: 'AC', confidence: 'high' }, checks: { exScoreFormulaMatch: true, missCountFormulaMatch: true, withinNotesLimit: true } };
describe('verification tier alpha', () => {
 it.each(['high','medium'] as const)('approves checked %s confidence scores', confidence => expect(classifyScoreAttackOcrTier({ ...valid, extracted: { ...valid.extracted, confidence } })).toBe('auto_approved'));
 it.each(['ex_score','miss_count'] as const)('classifies missing/mismatched MISS for %s', ruleType => {
  for (const missCount of [null, 2]) expect(classifyScoreAttackOcrTier({ ...valid, ruleType, ocrStatus: 'mismatch', extracted: { ...valid.extracted, missCount }, checks: { ...valid.checks, missCountFormulaMatch: false } })).toBe(ruleType === 'ex_score' ? 'needs_review_with_defaults' : 'needs_review_manual_input');
 });
 it.each(['null','negative','overflow','miss_negative','miss_overflow','low','formula','notes'] as const)('requires organizer input on %s', reason => {
  const input = structuredClone(valid);
  if (reason === 'null') input.extracted.exScore = null;
  if (reason === 'negative') input.extracted.exScore = -1;
  if (reason === 'overflow') input.extracted.exScore = 10001;
  if (reason === 'miss_negative') input.extracted.missCount = -1;
  if (reason === 'miss_overflow') input.extracted.missCount = 5001;
  if (reason === 'low') input.extracted.confidence = 'low';
  if (reason === 'formula') input.checks.exScoreFormulaMatch = false;
  if (reason === 'notes') input.checks.withinNotesLimit = false;
  expect(classifyScoreAttackOcrTier(input)).toBe('needs_review_manual_input');
 });
 it.each(['failed','rate_limited'] as const)('requires organizer input on %s', ocrStatus => expect(classifyScoreAttackOcrTier({ ocrStatus, verified: false, fallbackToManual: true, error: { code: 'OCR_FAILED', message: '' } })).toBe('needs_review_manual_input'));
});
