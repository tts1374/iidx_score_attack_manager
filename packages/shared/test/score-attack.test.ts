import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  calculateAaaDiff,
  calculateAaaThreshold,
  calculateDiffFromAbove,
  calculateMaxDiff,
  calculateMaxScore,
  calculateRankGrade,
  validateSubmissionBounds,
  verifyOcrNumbers,
} from '../src/index.js';
import type {
  OcrNumbersInput,
  OcrResult,
  RankingResponse,
  ScoreAttackApiErrorCode,
  ScoreAttackSubmissionPayload,
  ScoreAttackTournamentCreateRequest,
  ScoreAttackTournamentCreateResponse,
  SubmissionBoundsInput,
} from '../src/index.js';

const matchingNumbers = { exScore: 3512, missCount: 14, pgreat: 1580, great: 352, bad: 5, poor: 9 };

describe('verifyOcrNumbers', () => {
  it('verifies both formulas, including zero scores and zero misses', () => {
    expect(verifyOcrNumbers(matchingNumbers)).toEqual({
      exScoreFormulaMatch: true, missCountFormulaMatch: true, verified: true,
    });
    expect(verifyOcrNumbers({ exScore: 0, missCount: 0, pgreat: 0, great: 0, bad: 0, poor: 0 }).verified).toBe(true);
  });

  it('reports each formula independently and requires both to match', () => {
    expect(verifyOcrNumbers({ ...matchingNumbers, exScore: 3513 })).toEqual({
      exScoreFormulaMatch: false, missCountFormulaMatch: true, verified: false,
    });
    expect(verifyOcrNumbers({ ...matchingNumbers, missCount: 15 })).toEqual({
      exScoreFormulaMatch: true, missCountFormulaMatch: false, verified: false,
    });
    expect(verifyOcrNumbers({ ...matchingNumbers, exScore: 3513, missCount: 15 }).verified).toBe(false);
  });

  for (const field of Object.keys(matchingNumbers) as (keyof OcrNumbersInput)[]) {
    it.each([null, undefined, NaN, Infinity, -Infinity, 0.5, -1])('rejects %s in ' + field, (invalid) => {
      const result = verifyOcrNumbers({ ...matchingNumbers, [field]: invalid });
      expect(result.verified).toBe(false);
      expect(['exScore', 'pgreat', 'great'].includes(field)
        ? result.exScoreFormulaMatch : result.missCountFormulaMatch).toBe(false);
    });
  }

  it('does not accept fractional or negative operands even if their formula matches', () => {
    expect(verifyOcrNumbers({ ...matchingNumbers, pgreat: 0.5, great: 0, exScore: 1 }).exScoreFormulaMatch).toBe(false);
    expect(verifyOcrNumbers({ ...matchingNumbers, bad: -1, poor: 15 }).missCountFormulaMatch).toBe(false);
    expect(verifyOcrNumbers({}).verified).toBe(false);
  });
});

describe('validateSubmissionBounds', () => {
  it.each([
    { notes: 2000, exScore: 0, missCount: 0 },
    { notes: 2000, exScore: 4000, missCount: 2000 },
    { notes: 1, exScore: 2, missCount: 1 },
    { notes: 5000, exScore: 10000, missCount: 5000 },
    { exScore: 10000, missCount: 5000 },
    { notes: null, exScore: 10000, missCount: 5000 },
    { exScore: 0, missCount: 0 },
    { notes: 2000, exScore: 4000, missCount: null },
    { notes: 2000, exScore: 4000 },
    { exScore: 0, missCount: null },
    { exScore: 0 },
  ])('accepts zero and inclusive maxima: %j', (input) => {
    expect(validateSubmissionBounds(input)).toEqual({ ok: true });
  });

  it.each([
    { input: { notes: 2000, exScore: 4001 }, field: 'exScore', max: 4000 },
    { input: { notes: 2000, exScore: 0, missCount: 2001 }, field: 'missCount', max: 2000 },
    { input: { exScore: 10001 }, field: 'exScore', max: 10000 },
    { input: { exScore: 0, missCount: 5001 }, field: 'missCount', max: 5000 },
    { input: { notes: null, exScore: 10001 }, field: 'exScore', max: 10000 },
    { input: { notes: null, exScore: 0, missCount: 5001 }, field: 'missCount', max: 5000 },
  ])('rejects a value above its maximum: %j', ({ input, field, max }) => {
    expect(validateSubmissionBounds(input)).toEqual({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: `${field} must be an integer between 0 and ${max}`,
        details: { field, min: 0, max, reason: 'OUT_OF_RANGE' },
      },
    });
  });

  it.each([0, -1, 1.5, 5001, NaN, Infinity, -Infinity])('rejects invalid notes %s before checking scores', (notes) => {
    expect(validateSubmissionBounds({ notes, exScore: 0 })).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR', details: { field: 'notes', min: 1, max: 5000 } },
    });
  });

  for (const notes of [undefined, null, 2000]) {
    for (const field of ['exScore', 'missCount'] as const) {
      it.each([-1, 0.5, NaN, Infinity, -Infinity])(`rejects invalid ${field} %s with notes=${notes}`, (invalid) => {
        const input: SubmissionBoundsInput = { exScore: 0, [field]: invalid };
        if (notes !== undefined) input.notes = notes;
        expect(validateSubmissionBounds(input)).toMatchObject({
          ok: false, error: { code: 'VALIDATION_ERROR', details: { field } },
        });
      });
    }
  }

  it('does not coerce malformed external numeric values', () => {
    for (const exScore of [null, undefined, '0', true]) {
      expect(validateSubmissionBounds({ exScore } as unknown as SubmissionBoundsInput)).toMatchObject({
        ok: false, error: { details: { field: 'exScore', reason: 'EXPECTED_INTEGER' } },
      });
    }
    expect(validateSubmissionBounds({ exScore: 0, notes: '2000' } as unknown as SubmissionBoundsInput)).toMatchObject({
      ok: false, error: { details: { field: 'notes', reason: 'EXPECTED_INTEGER' } },
    });
  });
});

describe('MAX, AAA, and rank calculations', () => {
  it('calculates MAX differences and rounds AAA up', () => {
    expect(calculateMaxScore(2000)).toBe(4000);
    expect(calculateMaxDiff(3512, 2000)).toBe(-488);
    expect(calculateMaxDiff(4000, 2000)).toBe(0);
    expect(calculateAaaThreshold(2000)).toBe(3556);
    expect(calculateAaaDiff(3512, 2000)).toBe(-44);
    expect(calculateAaaDiff(3556, 2000)).toBe(0);
    expect(calculateAaaDiff(3710, 2000)).toBe(154);
    expect(calculateMaxDiff(0, 1)).toBe(-2);
    expect(calculateAaaThreshold(1)).toBe(2);
    expect(calculateMaxScore(5000)).toBe(10000);
    // Ranking totals may exceed the per-chart notes validation limit.
    expect(calculateMaxDiff(12480, 7800)).toBe(-3120);
  });

  it.each([null, undefined, 0, -1, 1.5, NaN, Infinity])('returns null for missing/invalid notes %s', (notes) => {
    expect(calculateMaxScore(notes)).toBeNull();
    expect(calculateMaxDiff(100, notes)).toBeNull();
    expect(calculateAaaThreshold(notes)).toBeNull();
    expect(calculateAaaDiff(100, notes)).toBeNull();
    expect(calculateRankGrade(100, notes)).toBeNull();
  });

  it.each([
    [4000, 'AAA'], [3556, 'AAA'], [3555, 'AA'],
    [3112, 'AA'], [3111, 'A'], [2667, 'A'], [2666, 'B'],
    [2223, 'B'], [2222, 'C'], [1778, 'C'], [1777, 'D'],
    [1334, 'D'], [1333, 'E'], [889, 'E'], [888, 'F'], [0, 'F'],
  ] as const)('classifies EX %s at notes=2000 as %s', (score, grade) => {
    expect(calculateRankGrade(score, 2000)).toBe(grade);
  });

  it.each([-1, 0.5, NaN, Infinity])('cannot classify invalid EX %s', (score) => {
    expect(calculateRankGrade(score, 2000)).toBeNull();
  });
});

describe('calculateDiffFromAbove', () => {
  it('subtracts the preceding EX score, keeping ties as zero', () => {
    expect(calculateDiffFromAbove({ ruleType: 'ex_score', myScore: 3512, aboveScore: 3536 })).toBe(-24);
    expect(calculateDiffFromAbove({ ruleType: 'ex_score', myScore: 3512, aboveScore: 3512 })).toBe(0);
    expect(calculateDiffFromAbove({ ruleType: 'ex_score', myScore: 0, aboveScore: 0 })).toBe(0);
    expect(calculateDiffFromAbove({ ruleType: 'ex_score', myScore: 3512, aboveScore: null })).toBeNull();
  });

  it('subtracts the preceding BP, retaining zero misses as valid values', () => {
    expect(calculateDiffFromAbove({ ruleType: 'miss_count', myMiss: 7, aboveMiss: 4 })).toBe(3);
    expect(calculateDiffFromAbove({ ruleType: 'miss_count', myMiss: 4, aboveMiss: 4 })).toBe(0);
    expect(calculateDiffFromAbove({ ruleType: 'miss_count', myMiss: 3, aboveMiss: 0 })).toBe(3);
    expect(calculateDiffFromAbove({ ruleType: 'miss_count', myMiss: 0, aboveMiss: 0 })).toBe(0);
    expect(calculateDiffFromAbove({ ruleType: 'miss_count', myMiss: 0, aboveMiss: null })).toBeNull();
  });
});

describe('score attack public contracts', () => {
  it('supports creation, OCR success/fallback, and manual submission DTOs', () => {
    const request: ScoreAttackTournamentCreateRequest = {
      id: 'tournament', title: 'SA', hashtag: 'IIDX_SA', startDate: '2026-12-14', endDate: '2026-12-20',
      songs: [{ title: '冥', playStyle: 'SP', difficulty: 'ANOTHER', level: '12', ruleType: 'ex_score', notes: 2000 }],
    };
    const response: ScoreAttackTournamentCreateResponse = {
      tournament: { ...request, isAcceptingSubmissions: true, isResultPublic: false, songs: [] },
      adminToken: 'token', adminUrl: '/tournaments/tournament/admin#token=token',
    };
    const ocr: OcrResult = {
      ocrStatus: 'verified', verified: true,
      extracted: {
        exScore: 3512, missCount: 14, judge: { pgreat: 1580, great: 352, good: 38, bad: 5, poor: 9 },
        detectedSide: '1P', detectedEnv: 'AC', playOption: '正規', confidence: 'high',
      },
      checks: { exScoreFormulaMatch: true, missCountFormulaMatch: true, withinNotesLimit: true },
      ocrToken: 'signed-token',
    };
    const fallback: OcrResult = {
      ocrStatus: 'rate_limited', verified: false, fallbackToManual: true,
      error: { code: 'OCR_RATE_LIMITED', message: 'Enter manually' },
    };
    const manual: ScoreAttackSubmissionPayload = {
      songId: 'song', djName: 'DJ', exScore: 0, missCount: null, isManualEdited: true, ocrStatus: 'manual',
    };
    expect(response.tournament.id).toBe(request.id);
    expect(ocr.extracted.playOption).toBe('正規');
    expect(fallback.fallbackToManual).toBe(true);
    expect(manual.missCount).toBeNull();
    expectTypeOf<'VALIDATION_ERROR' | 'RESULTS_NOT_PUBLIC'>().toExtend<ScoreAttackApiErrorCode>();
  });

  it('defines separate overall/song rankings without raw browser identity or evidence images', () => {
    expectTypeOf<RankingResponse['overallRanking'][number]>().not.toHaveProperty('browserId');
    expectTypeOf<RankingResponse['overallRanking'][number]>().not.toHaveProperty('imageUrl');
    expectTypeOf<RankingResponse['songRankings'][number]['entries'][number]>().not.toHaveProperty('browserId');
    expectTypeOf<RankingResponse['songRankings'][number]['entries'][number]>().not.toHaveProperty('imageUrl');
    expectTypeOf<RankingResponse['overallRanking'][number]['maxDiff']>().toEqualTypeOf<number | null>();
    expectTypeOf<RankingResponse['songRankings'][number]['song']['aaaThreshold']>().toEqualTypeOf<number | null>();
  });
});
