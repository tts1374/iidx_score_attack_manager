import React from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Menu, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { sha256Hex, classifyScoreAttackOcrTier } from '@iidx/shared';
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
  onPickImage: () => void;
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

export function ScoreDraftForm({ detail, chart, selection, busy, onSaved, onPickImage }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const { appDb, opfs, scoreAttackClient } = useAppServices();
  const store = React.useMemo(() => new ScoreDraftStore(appDb, opfs), [appDb, opfs]);
  const [image, setImage] = React.useState<SelectedScoreImage | null>(null);
  const [payload, setPayload] = React.useState<DraftPayload>(emptyPayload);
  const [tier, setTier] = React.useState<import('@iidx/shared').ScoreAttackVerificationTier>('needs_review_manual_input');
  const [reason, setReason] = React.useState('failed');
  const [retryAnchor, setRetryAnchor] = React.useState<HTMLElement | null>(null);

  const [reading, setReading] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const readGeneration = React.useRef(0);
  const saveLock = React.useRef(false);

  const readImage = React.useCallback(async (selected: SelectedScoreImage) => {
    const generation = ++readGeneration.current;
    setError(null);
    setPayload(current => ({ ...clearToken(current), exScore: null, missCount: null, ocrExScore: null, ocrMissCount: null, pgreat: null, great: null, bad: null, poor: null, ocrStatus: 'failed' }));
    setTier('needs_review_manual_input');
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
      const tier = classifyScoreAttackOcrTier({ ...result, ruleType: chart.ruleType ?? 'ex_score' });
      setTier(tier);
      setReason(result.ocrStatus === 'rate_limited' ? 'busy' : !('extracted' in result) ? 'failed'
        : !result.checks.withinNotesLimit ? 'bounds' : result.extracted.confidence === 'low' ? 'uncertain'
        : !result.checks.exScoreFormulaMatch ? 'score' : 'miss');
      if ('extracted' in result && tier !== 'needs_review_manual_input') {
        const { extracted } = result;

        const verified = tier === 'auto_approved' && result.ocrStatus === 'verified' && result.verified && !!result.ocrToken;
        setPayload(current => ({
          ...clearToken(current), exScore: extracted.exScore, missCount: extracted.missCount, pgreat: extracted.judge.pgreat, great: extracted.judge.great,
          bad: extracted.judge.bad, poor: extracted.judge.poor,
          ocrStatus: verified ? 'verified' : 'mismatch',
          ...(verified && result.ocrToken ? { ocrToken: result.ocrToken } : {}),
          ocrExScore: extracted.exScore, ocrMissCount: extracted.missCount,
          isManualEdited: false,
          playEnv: extracted.detectedEnv === 'UNKNOWN' ? current.playEnv ?? null : extracted.detectedEnv,
          playOption: extracted.playOption ?? current.playOption ?? 'UNKNOWN',
        }));
      } else {
        setPayload(current => ({ ...clearToken(current), ocrStatus: result.ocrStatus === 'verified' ? 'mismatch' : result.ocrStatus, ...('extracted' in result ? { playEnv: result.extracted.detectedEnv === 'UNKNOWN' ? current.playEnv ?? null : result.extracted.detectedEnv, playOption: result.extracted.playOption ?? current.playOption ?? 'UNKNOWN' } : {}) }));
      }
    } catch (cause) {
      if (generation !== readGeneration.current) return;
      const status: ScoreAttackOcrStatus = cause instanceof ScoreAttackClientError && cause.status === 429 ? 'rate_limited' : 'failed';
      setReason(status === 'rate_limited' ? 'busy' : 'failed');
      setPayload(current => ({ ...clearToken(current), ocrStatus: status }));
    } finally {
      if (generation === readGeneration.current) setReading(false);
    }
  }, [appDb, chart.notes, chart.remoteSongId, chart.ruleType, scoreAttackClient]);

  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setImage(null);
    setPayload(emptyPayload());
    setTier('needs_review_manual_input');
    setReading(false);
    const load = async () => {
      const profile = await appDb.getPlayerProfile();
      const saved = selection === undefined
        ? await store.load(detail.tournamentUuid, chart.chartId, detail.remoteTournamentId!) : null;
      if (cancelled) return;
      if (saved) {
        setPayload(saved.draft.payload);
        setTier(saved.draft.verificationTier ?? 'needs_review_manual_input');
        setReason(['failed', 'busy', 'score', 'bounds', 'uncertain', 'miss'].includes(saved.draft.verificationReason ?? '')
          ? saved.draft.verificationReason! : saved.draft.payload.ocrStatus === 'rate_limited' ? 'busy' : 'failed');
        setImage({ encoded: { bytes: saved.bytes, blob: saved.image, mimeType: saved.draft.mimeType, width: 0, height: 0 },
          evidenceSha256: saved.draft.evidenceSha256, evidenceUpdateSeq: saved.draft.evidenceUpdateSeq });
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

  const save = async () => {
    if (!image || saveLock.current || busy || reading || loading) return;
    const djName = payload.djName.trim();
    const djNameLength = Array.from(djName).length;
    if (djNameLength < 1 || djNameLength > 12) {
      setError(t(djNameLength < 1 ? 'score_attack.player.dj_name_required' : 'score_attack.player.dj_name_limit'));
      return;
    }
    saveLock.current = true;
    setSaving(true);
    setError(null);
    try {
      const saved: SavedScoreDraft = {
        image: image.encoded.blob, bytes: image.encoded.bytes,
        draft: {
          version: 1, verificationTier: tier, revision: crypto.randomUUID(), remoteTournamentId: detail.remoteTournamentId!,
          ...(tier === 'needs_review_manual_input' ? { verificationReason: reason } : {}),
          evidenceSha256: image.evidenceSha256, evidenceUpdateSeq: image.evidenceUpdateSeq,
          imageSha256: sha256Hex(image.encoded.bytes), mimeType: image.encoded.mimeType,
          submissionStatus: null,
          payload: tier === 'needs_review_manual_input' ? { ...clearToken(payload), djName, exScore: null, missCount: null,
            ocrExScore: null, ocrMissCount: null, pgreat: null, great: null, bad: null, poor: null, isManualEdited: false,
            ocrStatus: payload.ocrStatus === 'verified' ? 'mismatch' : payload.ocrStatus }
            : { ...payload, djName, isManualEdited: false },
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

  const disabled = busy || reading || loading || saving;
  return (
    <section className="detailCard" data-testid="score-draft-form">
      <Stack spacing={1.5} sx={{ minWidth: 0 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>{t('score_attack.draft.title')}</Typography>
        {reading || loading ? (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }} role="status">
            <CircularProgress size={18} /><Typography variant="body2">{t(`score_attack.reading.${reading ? 'reading' : 'preparing'}`)}</Typography>
          </Stack>
        ) : image ? (
          <>
            <Alert severity={tier === 'auto_approved' ? 'success' : tier === 'needs_review_with_defaults' ? 'warning' : 'error'}>
              <Typography sx={{ fontWeight: 700 }}>{t(`score_attack.tiers.${tier}.title`)}</Typography>
              <Typography variant="body2">{t(`score_attack.tiers.${tier}.notice`)}</Typography>
              {tier === 'needs_review_manual_input' ? <Chip size="small" label={t(`score_attack.tiers.reason.${reason}`)} /> : null}
            </Alert>
            <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1 }}>
              {(['EX SCORE', 'MISS COUNT'] as const).map((label, index) => (
                <Box key={label} sx={{ p: 1.5, border: '1px', borderStyle: tier === 'needs_review_manual_input' ? 'dashed' : 'solid', borderColor: 'divider', borderRadius: 1 }}>
                  <Typography variant="caption">{label}</Typography>
                  <Typography variant="h5">{tier === 'needs_review_manual_input' ? '—' : (index === 0 ? payload.exScore : payload.missCount) ?? '—'}</Typography>
                  <Typography variant="caption">{t(tier === 'needs_review_manual_input' ? 'score_attack.tiers.organizer_input' : index === 0 || tier === 'auto_approved' ? 'score_attack.tiers.checked' : 'score_attack.tiers.compare')}</Typography>
                </Box>
              ))}
            </Box>
          </>
        ) : <Typography variant="body2">{t('score_attack.submission.image_required')}</Typography>}
        <TextField size="small" fullWidth label={t('score_attack.player.dj_name')} required value={payload.djName}
          disabled={disabled} onChange={event => setPayload(current => ({ ...current, djName: event.target.value }))} />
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
        <Button size="small" variant={tier === 'needs_review_manual_input' ? 'contained' : 'outlined'} disabled={disabled || !image}
          onClick={event => tier === 'needs_review_manual_input' ? onPickImage() : tier === 'needs_review_with_defaults' ? setRetryAnchor(event.currentTarget) : image && void readImage(image)}>
          {t(tier === 'needs_review_manual_input' ? 'score_attack.tiers.retake' : tier === 'needs_review_with_defaults' ? 'score_attack.tiers.retry_or_retake' : 'score_attack.reading.retry')}
        </Button>
        <Menu anchorEl={retryAnchor} open={retryAnchor !== null} onClose={() => setRetryAnchor(null)}>
          <MenuItem onClick={() => { setRetryAnchor(null); if (image) void readImage(image); }}>{t('score_attack.reading.retry')}</MenuItem>
          <MenuItem onClick={() => { setRetryAnchor(null); onPickImage(); }}>{t('score_attack.tiers.change_image')}</MenuItem>
        </Menu>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>{t('score_attack.draft.local_notice')}</Typography>
        {error ? <Alert severity="error">{error}</Alert> : null}
        <Button variant={tier === 'needs_review_manual_input' ? 'outlined' : 'contained'} disabled={disabled || !image} onClick={() => void save()}>{t(`score_attack.tiers.${tier}.save`)}</Button>
      </Stack>
    </section>
  );
}
