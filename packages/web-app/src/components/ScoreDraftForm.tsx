import React from 'react';
import { Alert, Button, Chip, CircularProgress, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { sha256Hex, validateSubmissionBounds } from '@iidx/shared';
import type { ScoreAttackOcrStatus, ScoreAttackPlayEnv, ScoreAttackPlayOption, ScoreAttackSubmissionPayload } from '@iidx/shared';
import type { TournamentDetailChart, TournamentDetailItem } from '@iidx/db';
import { useAppServices } from '../services/context';
import { ScoreAttackClientError } from '../services/score-attack-client';
import { ScoreDraftStore, type SavedScoreDraft } from '../services/score-draft';
import type { EncodedWebpImageResult } from '../utils/image';

export interface SelectedScoreImage {
  encoded: EncodedWebpImageResult;
  evidenceSha256: string;
  evidenceUpdateSeq: number;
}

interface Props {
  detail: TournamentDetailItem;
  chart: TournamentDetailChart;
  selection: SelectedScoreImage | null | undefined;
  busy: boolean;
  onSaved: () => Promise<void> | void;
}

type DraftPayload = Omit<ScoreAttackSubmissionPayload, 'songId'>;
const options: ScoreAttackPlayOption[] = ['正規', 'MIRROR', 'RANDOM', 'R-RANDOM', 'S-RANDOM', 'FLIP', 'UNKNOWN'];
const emptyPayload = (): DraftPayload => ({ djName: '', exScore: 0, playEnv: null, playOption: 'UNKNOWN', isManualEdited: false, ocrStatus: 'manual' });
function clearToken(payload: DraftPayload): DraftPayload {
  const copy = { ...payload };
  delete copy.ocrToken;
  return copy;
}

export function ScoreDraftForm({ detail, chart, selection, busy, onSaved }: Props): JSX.Element {
  const { t } = useTranslation();
  const { appDb, opfs, scoreAttackClient } = useAppServices();
  const store = React.useMemo(() => new ScoreDraftStore(appDb, opfs), [appDb, opfs]);
  const [image, setImage] = React.useState<SelectedScoreImage | null>(null);
  const [payload, setPayload] = React.useState<DraftPayload>(emptyPayload);
  const [exScore, setExScore] = React.useState('');
  const [missCount, setMissCount] = React.useState('');
  const [locked, setLocked] = React.useState(false);
  const [reading, setReading] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const readGeneration = React.useRef(0);
  const saveLock = React.useRef(false);

  const readImage = React.useCallback(async (selected: SelectedScoreImage) => {
    const generation = ++readGeneration.current;
    setLocked(false);
    setError(null);
    setPayload(current => ({ ...clearToken(current), ocrStatus: 'manual' }));
    if (!scoreAttackClient.isAvailable()) {
      setReading(false);
      return;
    }
    setReading(true);
    try {
      const browserId = await appDb.getOrCreateBrowserId();
      const result = await scoreAttackClient.requestOcr(browserId, {
        image: selected.encoded.blob,
        ...(chart.remoteSongId != null ? { songId: chart.remoteSongId } : {}),
        ...(chart.notes != null ? { notes: chart.notes } : {}),
      });
      if (generation !== readGeneration.current) return;
      if ('extracted' in result) {
        const { extracted } = result;
        setExScore(extracted.exScore == null ? '' : String(extracted.exScore));
        setMissCount(extracted.missCount == null ? '' : String(extracted.missCount));
        const verified = result.ocrStatus === 'verified' && result.verified && !!result.ocrToken;
        setPayload(current => ({
          ...clearToken(current), pgreat: extracted.judge.pgreat, great: extracted.judge.great,
          bad: extracted.judge.bad, poor: extracted.judge.poor,
          ocrStatus: verified ? 'verified' : 'mismatch',
          ...(verified && result.ocrToken ? { ocrToken: result.ocrToken } : {}),
          ocrExScore: extracted.exScore, ocrMissCount: extracted.missCount,
          isManualEdited: false,
          playEnv: extracted.detectedEnv === 'UNKNOWN' ? current.playEnv ?? null : extracted.detectedEnv,
          playOption: extracted.playOption ?? current.playOption ?? 'UNKNOWN',
        }));
        setLocked(verified);
      } else {
        setPayload(current => ({ ...clearToken(current), ocrStatus: result.ocrStatus }));
      }
    } catch (cause) {
      if (generation !== readGeneration.current) return;
      const status: ScoreAttackOcrStatus = cause instanceof ScoreAttackClientError && cause.status === 429 ? 'rate_limited' : 'failed';
      setPayload(current => ({ ...clearToken(current), ocrStatus: status }));
    } finally {
      if (generation === readGeneration.current) setReading(false);
    }
  }, [appDb, chart.notes, chart.remoteSongId, scoreAttackClient]);

  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setImage(null);
    setPayload(emptyPayload());
    setExScore('');
    setMissCount('');
    setLocked(false);
    setReading(false);
    const load = async () => {
      const profile = await appDb.getPlayerProfile();
      const saved = selection === undefined
        ? await store.load(detail.tournamentUuid, chart.chartId, detail.remoteTournamentId!) : null;
      if (cancelled) return;
      if (saved) {
        setPayload(saved.draft.payload);
        setExScore(String(saved.draft.payload.exScore));
        setMissCount(saved.draft.payload.missCount == null ? '' : String(saved.draft.payload.missCount));
        setImage({ encoded: { bytes: saved.bytes, blob: saved.image, mimeType: saved.draft.mimeType, width: 0, height: 0 },
          evidenceSha256: saved.draft.evidenceSha256, evidenceUpdateSeq: saved.draft.evidenceUpdateSeq });
        setLocked(saved.draft.payload.ocrStatus === 'verified' && !!saved.draft.payload.ocrToken && !saved.draft.payload.isManualEdited);
      } else {
        setPayload({ ...emptyPayload(), djName: profile.djName, playEnv: profile.defaultPlayEnv || null });
        setImage(selection ?? null);
        if (selection) void readImage(selection);
      }
    };
    void load().catch(() => { if (!cancelled) setError(t('score_attack.draft.load_failed')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; readGeneration.current += 1; };
  }, [appDb, chart.chartId, detail.remoteTournamentId, detail.tournamentUuid, readImage, selection, store, t]);

  const changeScore = (field: 'exScore' | 'missCount', value: string) => {
    if (locked) return;
    if (field === 'exScore') setExScore(value); else setMissCount(value);
    setPayload(current => ({ ...clearToken(current), isManualEdited: true }));
    setError(null);
  };

  const save = async () => {
    if (!image || saveLock.current || busy || reading || loading) return;
    const djName = payload.djName.trim();
    const djNameLength = Array.from(djName).length;
    if (djNameLength < 1 || djNameLength > 12) {
      setError(t(djNameLength < 1 ? 'score_attack.player.dj_name_required' : 'score_attack.player.dj_name_limit'));
      return;
    }
    if (chart.ruleType === 'miss_count' && missCount.trim() === '') {
      setError(t('score_attack.draft.miss_required'));
      return;
    }
    const score = exScore.trim() === '' ? NaN : Number(exScore);
    const miss = missCount.trim() === '' ? null : Number(missCount);
    const bounds = validateSubmissionBounds({ exScore: score, missCount: miss, notes: chart.notes ?? null });
    if (!bounds.ok) {
      setError(t('score_attack.draft.score_bounds', {
        field: bounds.error.details.field === 'missCount' ? 'MISS COUNT' : 'EX SCORE', max: bounds.error.details.max,
      }));
      return;
    }
    saveLock.current = true;
    setSaving(true);
    setError(null);
    try {
      const saved: SavedScoreDraft = {
        image: image.encoded.blob, bytes: image.encoded.bytes,
        draft: {
          version: 1, revision: crypto.randomUUID(), remoteTournamentId: detail.remoteTournamentId!,
          evidenceSha256: image.evidenceSha256, evidenceUpdateSeq: image.evidenceUpdateSeq,
          imageSha256: sha256Hex(image.encoded.bytes), mimeType: image.encoded.mimeType,
          submissionStatus: null,
          payload: { ...clearToken(payload), djName, exScore: score, missCount: miss,
            ...(payload.ocrStatus === 'verified' && !payload.isManualEdited && payload.ocrToken ? { ocrToken: payload.ocrToken } : {}) },
        },
      };
      await store.save(detail.tournamentUuid, chart.chartId, saved);
      await onSaved();
    } catch {
      setError(t('score_attack.draft.save_failed'));
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  };

  const verified = payload.ocrStatus === 'verified' && !!payload.ocrToken && !payload.isManualEdited;
  const disabled = busy || reading || loading || saving;
  const badgeKey = payload.isManualEdited ? 'score_attack.reading.edited' : verified ? 'score_attack.reading.locked'
    : payload.ocrStatus === 'manual' ? 'score_attack.reading.manual' : 'score_attack.draft.check_badge';
  const messageKey = payload.ocrStatus === 'manual' && !payload.isManualEdited ? 'score_attack.draft.manual_notice'
    : `score_attack.reading.${verified ? 'verified' : payload.isManualEdited && ['manual', 'verified'].includes(payload.ocrStatus)
      ? 'unlock_notice' : payload.ocrStatus}`;

  return (
    <section className="detailCard" data-testid="score-draft-form">
      <Stack spacing={1.5} sx={{ minWidth: 0 }}>
        <Typography variant="subtitle1" fontWeight={700}>{t('score_attack.draft.title')}</Typography>
        {reading || loading ? (
          <Stack direction="row" spacing={1} alignItems="center" role="status">
            <CircularProgress size={18} /><Typography variant="body2">{t(`score_attack.reading.${reading ? 'reading' : 'preparing'}`)}</Typography>
          </Stack>
        ) : image ? (
          <>
            <Chip color={verified ? 'success' : 'warning'} label={t(badgeKey)}
              sx={{ alignSelf: 'flex-start', maxWidth: '100%', height: 'auto', '& .MuiChip-label': { whiteSpace: 'normal', py: 0.5 } }}
              data-testid="score-draft-status" data-verified={verified} />
            <Typography variant="body2">{t(messageKey)}</Typography>
            {!verified && (payload.ocrExScore != null || payload.ocrMissCount != null) ? (
              <Typography variant="body2" color="text.secondary">{t('score_attack.draft.reference', {
                exScore: payload.ocrExScore ?? '—', missCount: payload.ocrMissCount ?? '—',
              })}</Typography>
            ) : null}
          </>
        ) : <Typography variant="body2">{t('score_attack.submission.image_required')}</Typography>}
        <TextField size="small" fullWidth label={t('score_attack.player.dj_name')} required value={payload.djName}
          disabled={disabled} onChange={event => setPayload(current => ({ ...current, djName: event.target.value }))} />
        <Stack direction="row" spacing={1}>
          <TextField size="small" fullWidth label="EX SCORE" required value={exScore} disabled={disabled || !image}
            inputProps={{ readOnly: locked, inputMode: 'numeric' }} onChange={event => changeScore('exScore', event.target.value)} />
          <TextField size="small" fullWidth label="MISS COUNT" required={chart.ruleType === 'miss_count'} value={missCount}
            disabled={disabled || !image} inputProps={{ readOnly: locked, inputMode: 'numeric' }}
            onChange={event => changeScore('missCount', event.target.value)} />
        </Stack>
        {chart.ruleType === 'miss_count' ? <Typography variant="body2">{t('score_attack.draft.miss_required')}</Typography> : null}
        {locked ? <Button size="small" variant="outlined" disabled={disabled} onClick={() => setLocked(false)}>{t('score_attack.draft.unlock')}</Button> : null}
        <Stack direction="row" spacing={1}>
          <TextField size="small" fullWidth select label={t('score_attack.player.play_env')} value={payload.playEnv ?? ''} disabled={disabled}
            onChange={event => setPayload(current => ({ ...current, playEnv: (event.target.value || null) as ScoreAttackPlayEnv | null }))}>
            <MenuItem value="">{t('score_attack.player.env_unset')}</MenuItem>
            <MenuItem value="AC">{t('score_attack.player.env_ac')}</MenuItem><MenuItem value="INF">{t('score_attack.player.env_inf')}</MenuItem>
          </TextField>
          <TextField size="small" fullWidth select label={t('score_attack.player.play_option')} value={payload.playOption ?? 'UNKNOWN'} disabled={disabled}
            onChange={event => setPayload(current => ({ ...current, playOption: event.target.value as ScoreAttackPlayOption }))}>
            {options.map(option => <MenuItem key={option} value={option}>{option === '正規' ? t('score_attack.player.option_regular')
              : option === 'UNKNOWN' ? t('score_attack.player.option_unknown') : option}</MenuItem>)}
          </TextField>
        </Stack>
        <Button size="small" variant="outlined" disabled={disabled || !image} onClick={() => image && void readImage(image)}>{t('score_attack.reading.retry')}</Button>
        <Typography variant="body2" color="text.secondary">{t('score_attack.draft.local_notice')}</Typography>
        {error ? <Alert severity="error">{error}</Alert> : null}
        <Button variant="contained" disabled={disabled || !image} onClick={() => void save()}>{t('score_attack.draft.save')}</Button>
      </Stack>
    </section>
  );
}
