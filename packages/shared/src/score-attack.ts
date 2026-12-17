import type { ErrorParams } from './errors.js';

export type ScoreAttackRuleType = 'ex_score' | 'miss_count';
export type ScoreAttackPlayEnv = 'AC' | 'INF';
export type ScoreAttackPlayOption =
  | '正規' | 'MIRROR' | 'RANDOM' | 'R-RANDOM' | 'S-RANDOM' | 'FLIP' | 'UNKNOWN';
export type ScoreAttackDetectedSide = '1P' | '2P' | 'UNKNOWN';
export type ScoreAttackDetectedEnv = ScoreAttackPlayEnv | 'UNKNOWN';
export type ScoreAttackOcrConfidence = 'high' | 'medium' | 'low';
export type ScoreAttackOcrStatus = 'verified' | 'mismatch' | 'failed' | 'rate_limited' | 'manual';
export type ScoreAttackSubmissionStatus = 'approved' | 'needs_review' | 'rejected';
export type ScoreAttackRankGrade = 'AAA' | 'AA' | 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export interface ScoreAttackSongInput {
  chartId?: number | null;
  title: string;
  playStyle: 'SP' | 'DP';
  difficulty: 'BEGINNER' | 'NORMAL' | 'HYPER' | 'ANOTHER' | 'LEGGENDARIA';
  level: string;
  ruleType: ScoreAttackRuleType;
  notes?: number | null;
}

export interface ScoreAttackSong extends ScoreAttackSongInput {
  id: string;
  songOrder: number;
}

export interface ScoreAttackTournament {
  id: string;
  title: string;
  hashtag: string;
  organizerName?: string;
  ruleSummary?: string;
  startDate: string;
  endDate: string;
  isAcceptingSubmissions: boolean;
  isResultPublic: boolean;
  songs: ScoreAttackSong[];
}

export interface OcrJudgeBreakdown {
  pgreat: number | null;
  great: number | null;
  good?: number | null;
  bad: number | null;
  poor: number | null;
}

export interface OcrExtractedData {
  exScore: number | null;
  missCount: number | null;
  judge: OcrJudgeBreakdown;
  detectedSide: ScoreAttackDetectedSide;
  detectedEnv: ScoreAttackDetectedEnv;
  playOption?: ScoreAttackPlayOption;
  confidence: ScoreAttackOcrConfidence;
}

export interface OcrChecks {
  exScoreFormulaMatch: boolean;
  missCountFormulaMatch: boolean;
  withinNotesLimit: boolean;
}

export type ScoreAttackApiErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'RATE_LIMITED'
  | 'OCR_RATE_LIMITED'
  | 'OCR_FAILED'
  | 'IMAGE_EXPIRED'
  | 'RESULTS_NOT_PUBLIC'
  | 'INTERNAL_ERROR';

export interface ScoreAttackApiError {
  code: ScoreAttackApiErrorCode;
  message: string;
  details?: ErrorParams;
}

export interface ScoreAttackApiErrorResponse {
  error: ScoreAttackApiError;
}

export type OcrResult = {
  ocrStatus: 'verified' | 'mismatch';
  verified: boolean;
  extracted: OcrExtractedData;
  checks: OcrChecks;
  ocrToken?: string;
} | {
  ocrStatus: 'failed' | 'rate_limited';
  verified: false;
  fallbackToManual: true;
  error: ScoreAttackApiError;
};

export interface SubmissionRecord {
  id: string;
  tournamentId: string;
  songId: string;
  djName: string;
  playEnv: ScoreAttackPlayEnv | null;
  playOption: ScoreAttackPlayOption | null;
  exScore: number | null;
  missCount: number | null;
  pgreat: number | null;
  great: number | null;
  bad: number | null;
  poor: number | null;
  ocrExScore: number | null;
  ocrMissCount: number | null;
  ocrVerified: boolean;
  isManualEdited: boolean;
  ocrStatus: ScoreAttackOcrStatus;
  status: ScoreAttackSubmissionStatus;
  reviewNote: string | null;
  reviewedAt: string | null;
  imageUrl: string | null;
  submittedAt: string;
  updatedAt: string;
}

export interface ScoreAttackTournamentCreateRequest {
  id: string;
  title: string;
  hashtag: string;
  organizerName?: string;
  ruleSummary?: string;
  startDate: string;
  endDate: string;
  songs: ScoreAttackSongInput[];
}

export interface ScoreAttackTournamentResponse {
  tournament: ScoreAttackTournament;
}

export interface ScoreAttackTournamentCreateResponse extends ScoreAttackTournamentResponse {
  adminToken: string;
  adminUrl: string;
}

/** Multipart fields; browser identity is supplied in the X-Browser-Id header. */
export interface ScoreAttackOcrRequest {
  image: Blob;
  songId?: string;
  notes?: number;
}

export type ScoreAttackOcrResponse = OcrResult;

/** JSON payload carried alongside the required image in multipart/form-data. */
export interface ScoreAttackSubmissionPayload {
  songId: string;
  djName: string;
  playEnv?: ScoreAttackPlayEnv | null;
  playOption?: ScoreAttackPlayOption | null;
  exScore: number | null;
  missCount?: number | null;
  pgreat?: number | null;
  great?: number | null;
  bad?: number | null;
  poor?: number | null;
  isManualEdited: boolean;
  ocrStatus: ScoreAttackOcrStatus;
  ocrExScore?: number | null;
  ocrMissCount?: number | null;
  ocrToken?: string;
}

export interface ScoreAttackSubmissionRequest {
  image: Blob;
  payload: ScoreAttackSubmissionPayload;
}

export interface ScoreAttackSubmissionResponse {
  submission: Pick<SubmissionRecord,
    'id' | 'tournamentId' | 'songId' | 'djName' | 'playEnv' | 'playOption'
    | 'exScore' | 'missCount' | 'status' | 'ocrVerified' | 'imageUrl' | 'updatedAt'
  > & { isUpdated: boolean };
  sharePayload: {
    hashtag: string;
    songTitle: string;
    scoreText: string;
    resultUrl: string;
  };
}

export interface ScoreAttackAdminSubmissionsRequest {
  status?: ScoreAttackSubmissionStatus;
  songId?: string;
}

export interface ScoreAttackAdminSubmissionsResponse {
  counts: { total: number; approved: number; needsReview: number; rejected: number };
  items: SubmissionRecord[];
}

export interface ScoreAttackSubmissionReviewRequest {
  status: 'approved' | 'rejected';
  exScore?: number;
  missCount?: number | null;
  reviewNote?: string;
}

export interface ScoreAttackSubmissionReviewResponse {
  submission: SubmissionRecord;
}

export interface ScoreAttackSettingsUpdateRequest {
  isResultPublic?: boolean;
  isAcceptingSubmissions?: boolean;
}

export type ScoreAttackSettingsUpdateResponse = ScoreAttackTournamentResponse;

export interface ScoreAttackOverallRankingEntry {
  rank: number;
  browserIdHash?: string;
  djName: string;
  playEnv: ScoreAttackPlayEnv | null;
  playOption: ScoreAttackPlayOption | null;
  participatedSongs: number;
  totalExScore: number;
  totalNotes: number | null;
  maxDiff: number | null;
  diffFromAbove: number | null;
  songBreakdown: { songId: string; exScore: number; missCount: number | null; rank: number }[];
}

export interface ScoreAttackSongRankingEntry {
  rank: number;
  submissionId: string;
  djName: string;
  playEnv: ScoreAttackPlayEnv | null;
  playOption: ScoreAttackPlayOption | null;
  exScore: number;
  missCount: number | null;
  maxDiff: number | null;
  aaaDiff: number | null;
  rankGrade: ScoreAttackRankGrade | null;
  diffFromAbove: number | null;
  ocrVerified: boolean;
  updatedAt: string;
}

export interface RankingResponse {
  tournament: Pick<ScoreAttackTournament,
    'id' | 'title' | 'hashtag' | 'startDate' | 'endDate' | 'isResultPublic'
    | 'organizerName' | 'ruleSummary'
  > & { participantCount: number; approvedSubmissionCount: number };
  overallRanking: ScoreAttackOverallRankingEntry[];
  songRankings: {
    song: Omit<ScoreAttackSong, 'songOrder'> & {
      maxScore: number | null;
      aaaThreshold: number | null;
    };
    entries: ScoreAttackSongRankingEntry[];
  }[];
}

export interface OcrNumbersInput {
  exScore?: number | null;
  missCount?: number | null;
  pgreat?: number | null;
  great?: number | null;
  bad?: number | null;
  poor?: number | null;
}

export interface OcrNumberVerification {
  exScoreFormulaMatch: boolean;
  missCountFormulaMatch: boolean;
  verified: boolean;
}

function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0;
}

/** Arithmetic evidence only; bounds and signed OCR tokens must be checked separately. */
export function verifyOcrNumbers(input: OcrNumbersInput): OcrNumberVerification {
  const { exScore, missCount, pgreat, great, bad, poor } = input;
  const exScoreFormulaMatch = isNonnegativeInteger(exScore)
    && isNonnegativeInteger(pgreat) && isNonnegativeInteger(great)
    && pgreat * 2 + great === exScore;
  const missCountFormulaMatch = isNonnegativeInteger(missCount)
    && isNonnegativeInteger(bad) && isNonnegativeInteger(poor)
    && bad + poor === missCount;
  return { exScoreFormulaMatch, missCountFormulaMatch, verified: exScoreFormulaMatch && missCountFormulaMatch };
}

export interface SubmissionBoundsInput {
  exScore: number;
  missCount?: number | null;
  notes?: number | null;
}

export type SubmissionBoundsResult = { ok: true } | {
  ok: false;
  error: ScoreAttackApiError & {
    code: 'VALIDATION_ERROR';
    details: {
      field: keyof SubmissionBoundsInput;
      min: number;
      max: number;
      reason: 'EXPECTED_INTEGER' | 'OUT_OF_RANGE';
    };
  };
};

export function validateSubmissionBounds(input: SubmissionBoundsInput): SubmissionBoundsResult {
  const { exScore, missCount, notes } = input;
  const fields: { field: keyof SubmissionBoundsInput; value: unknown; min: number; max: number }[] = [];
  if (notes != null) {
    fields.push({ field: 'notes', value: notes, min: 1, max: 5000 });
  }
  fields.push({ field: 'exScore', value: exScore, min: 0, max: notes == null ? 10000 : notes * 2 });
  if (missCount != null) {
    fields.push({ field: 'missCount', value: missCount, min: 0, max: notes ?? 5000 });
  }
  for (const { field, value, min, max } of fields) {
    const integer = typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
    if (!integer || value < min || value > max) {
      return {
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: `${field} must be an integer between ${min} and ${max}`,
          details: { field, min, max, reason: integer ? 'OUT_OF_RANGE' : 'EXPECTED_INTEGER' },
        },
      };
    }
  }
  return { ok: true };
}

/** Missing or invalid notes cannot produce a meaningful reference score. */
export function calculateMaxScore(notes?: number | null): number | null {
  return isNonnegativeInteger(notes) && notes > 0 ? notes * 2 : null;
}

export function calculateMaxDiff(exScore: number, notes?: number | null): number | null {
  const maxScore = calculateMaxScore(notes);
  return maxScore === null ? null : exScore - maxScore;
}

export function calculateAaaThreshold(notes?: number | null): number | null {
  const maxScore = calculateMaxScore(notes);
  return maxScore === null ? null : Math.ceil((maxScore * 8) / 9);
}

export function calculateAaaDiff(exScore: number, notes?: number | null): number | null {
  const threshold = calculateAaaThreshold(notes);
  return threshold === null ? null : exScore - threshold;
}

export function calculateRankGrade(exScore: number, notes?: number | null): ScoreAttackRankGrade | null {
  const maxScore = calculateMaxScore(notes);
  if (maxScore === null || !isNonnegativeInteger(exScore)) {
    return null;
  }
  const grades = ['AAA', 'AA', 'A', 'B', 'C', 'D', 'E'] as const;
  for (const [index, grade] of grades.entries()) {
    if (exScore >= Math.ceil((maxScore * (8 - index)) / 9)) {
      return grade;
    }
  }
  return 'F';
}

export type ScoreAttackDiffFromAboveInput = {
  ruleType: 'ex_score';
  myScore: number;
  aboveScore: number | null;
} | {
  ruleType: 'miss_count';
  myMiss: number;
  aboveMiss: number | null;
};

/** Pass null for the absent predecessor of the first entry; equal values yield zero. */
export function calculateDiffFromAbove(input: ScoreAttackDiffFromAboveInput): number | null {
  if (input.ruleType === 'ex_score') {
    return input.aboveScore === null ? null : input.myScore - input.aboveScore;
  }
  return input.aboveMiss === null ? null : input.myMiss - input.aboveMiss;
}

export type ScoreAttackVerificationTier = 'auto_approved' | 'needs_review_with_defaults' | 'needs_review_manual_input';

export function classifyScoreAttackOcrTier(input: OcrResult & { ruleType?: ScoreAttackRuleType }): ScoreAttackVerificationTier {
  if (input.ocrStatus === 'failed' || input.ocrStatus === 'rate_limited' || !('extracted' in input)) return 'needs_review_manual_input';
  const { extracted: e, checks: c } = input;
  if (e.exScore === null || !Number.isInteger(e.exScore) || e.exScore < 0 || e.exScore > 10000
    || (e.missCount !== null && (!Number.isInteger(e.missCount) || e.missCount < 0 || e.missCount > 5000))
    || !c.withinNotesLimit || !c.exScoreFormulaMatch || e.confidence === 'low'
    || (input.ruleType === 'miss_count' && (e.missCount === null || !c.missCountFormulaMatch))) return 'needs_review_manual_input';
  if (input.ocrStatus === 'verified' && c.missCountFormulaMatch && e.missCount !== null) return 'auto_approved';
  return 'needs_review_with_defaults';
}
