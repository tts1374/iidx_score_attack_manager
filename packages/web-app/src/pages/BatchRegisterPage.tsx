import React from 'react';
import { Alert, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, TextField } from '@mui/material';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlineOutlined';
import PhotoCameraOutlinedIcon from '@mui/icons-material/PhotoCameraOutlined';
import ImageOutlinedIcon from '@mui/icons-material/ImageOutlined';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import type { TournamentDetailItem } from '@iidx/db';
import type { ScoreAttackPlayEnv, ScoreAttackPlayOption } from '@iidx/shared';
import { useTranslation } from 'react-i18next';
import { BatchRegistration, batchPlayOptions, canSaveBatchChart } from '../services/batch-registration';
import type { BatchChart, BatchChartSettings } from '../services/batch-registration';
import { useAppServices } from '../services/context';
import './BatchRegisterPage.css';

export interface BatchRegisterHandle {
  leave: () => Promise<boolean>;
  reopen: () => void;
}

interface Props {
  detail: TournamentDetailItem;
  onSaved: (count: number) => Promise<void>;
}

const playEnvironments = ['AC', 'INF'] as const;
type ImagePicker = 'camera' | 'file';

export function BatchRegisterEntry({ onOpen }: { onOpen: () => void }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <section className="batchRegisterEntry" aria-labelledby="batch-register-entry-title">
      <h2 id="batch-register-entry-title">{t('batch_register.entry')}</h2>
      <Button variant="contained" endIcon={<ArrowForwardIcon />} onClick={onOpen}>{t('batch_register.title')}</Button>
    </section>
  );
}

function BatchCard({ slot, batch, playEnv, settings, onSettings, saving }: {
  slot: BatchChart;
  batch: BatchRegistration;
  playEnv: ScoreAttackPlayEnv;
  settings: BatchChartSettings;
  onSettings: (settings: BatchChartSettings) => void;
  saving: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const id = React.useId();
  const [expanded, setExpanded] = React.useState(false);
  const [confirmReplace, setConfirmReplace] = React.useState(false);
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const [previewUrl, setPreviewUrl] = React.useState('');
  const [now, setNow] = React.useState(Date.now);
  const camera = React.useRef<HTMLInputElement>(null);
  const picker = React.useRef<HTMLInputElement>(null);
  const { chart, status, reading, retryAt } = slot;
  const { chartId } = chart;
  const jpeg = slot.evidence?.jpeg;
  React.useEffect(() => {
    if (!jpeg) {
      setPreviewUrl('');
      return;
    }
    const url = URL.createObjectURL(jpeg);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [jpeg]);

  React.useEffect(() => {
    if (!retryAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [retryAt]);

  const payload = reading?.draft.payload;
  const tier = status === 'complete' ? reading?.draft.verificationTier : undefined;
  const tone = tier === 'auto_approved' ? 'success' : tier === 'needs_review_with_defaults' ? 'warning'
    : tier === 'needs_review_manual_input' ? 'danger' : status;
  const reason = reading?.draft.verificationReason;
  const disabled = saving || status === 'preparing' || Boolean(slot.writing);
  const choose = (source: ImagePicker) => {
    setConfirmReplace(false);
    (source === 'camera' ? camera : picker).current?.click();
  };
  const onPick = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) void batch.pick(chartId, file);
  };
  const replace = (source: ImagePicker = 'file') => {
    if (jpeg || (chart.updateSeq > 0 && !chart.fileDeleted)) setConfirmReplace(true);
    else choose(source);
  };
  const optionLabel = (option: ScoreAttackPlayOption) => option === '正規' ? t('score_attack.player.option_regular')
    : option === 'UNKNOWN' ? t('score_attack.player.option_unknown') : option;

  return (
    <article className="batchRegisterCard" data-tone={tone} aria-labelledby={id + '-song'}>
      <div className="batchRegisterCardHeader">
        <div>
          <h3 id={id + '-song'}>{chart.title}</h3>
          <div className="batchChartMeta">
            <span>{chart.playStyle}</span>
            <span className={'chart-diff--' + String(chart.difficulty).toLowerCase()}>{[chart.difficulty, chart.level].filter(Boolean).join(' ')}</span>
          </div>
        </div>
        <span className="batchStatus">
          {tier ? t('score_attack.tiers.' + tier + '.detail') : t('batch_register.status.' + status)}
        </span>
      </div>

      {status === 'empty' || status === 'unavailable' ? (
        <div className="batchImagePick">
          <Button className="batchCamera" variant="contained" startIcon={<PhotoCameraOutlinedIcon />} disabled={disabled}
            onClick={() => status === 'unavailable' ? replace('camera') : choose('camera')}>
            {t('batch_register.camera')}
          </Button>
          <Button variant="contained" startIcon={<ImageOutlinedIcon />} disabled={disabled}
            onClick={() => status === 'unavailable' ? replace() : choose('file')}>
            {t('batch_register.pick')}
          </Button>
        </div>
      ) : (
        <div className="batchRegisterCardBody">
          {previewUrl && (
            <button type="button" className="batchThumb" aria-label={t('batch_register.preview')} onClick={() => setPreviewOpen(true)}>
              <img src={previewUrl} alt="" />
              {status === 'paused' && <span>{t('batch_register.image_saved')}</span>}
            </button>
          )}
          <div className="batchRegisterCardInfo">
            {tier && (
              <>
                {reason && tier === 'needs_review_manual_input' && (
                  <span className="batchReason">{t('score_attack.tiers.reason.' + reason)}</span>
                )}
                <div className="batchScoreGrid">
                  <div><span>{t('batch_register.ex_score')}</span><strong>{payload?.exScore ?? '—'}</strong></div>
                  <div><span>{t('batch_register.miss_count')}</span><strong>{payload?.missCount ?? '—'}</strong></div>
                </div>
                {tier !== 'auto_approved' && <small>{t(tier === 'needs_review_manual_input' ? 'score_attack.tiers.organizer_input' : 'score_attack.tiers.compare')}</small>}
              </>
            )}
            {status === 'reading' && <LinearProgress aria-label={t('batch_register.status.reading')} />}
            {status === 'queued' && <strong>{t('batch_register.next')}</strong>}
            {status === 'paused' && <strong>{t('batch_register.resume_wait')}</strong>}
            {status === 'waiting' && <span className="batchReason">{retryAt
              ? t('batch_register.cooldown', { seconds: Math.max(0, Math.ceil((retryAt - now) / 1000)) })
              : t('batch_register.cooldown_ended')}</span>}
          </div>
        </div>
      )}

      <div className="batchRegisterCardFooter">
        <div className="batchCardActions">
          {status === 'paused' && <Button size="small" variant="outlined" disabled={disabled} onClick={() => batch.resume([chartId])}>{t('batch_register.resume')}</Button>}
          {status === 'complete' && <Button size="small" variant="outlined" disabled={disabled}
            onClick={() => tier === 'needs_review_manual_input' ? replace() : batch.resume([chartId])}>
            {t(tier === 'needs_review_manual_input' ? 'batch_register.retake' : 'batch_register.read_again')}
          </Button>}
          {status === 'waiting' && <Button size="small" variant="outlined" disabled={disabled} onClick={() => batch.retryNow(chartId)}>{t('batch_register.retry_now')}</Button>}
          {(status === 'paused' || status === 'complete' || status === 'queued' || status === 'waiting') && (
            <Button size="small" variant="outlined" disabled={disabled} onClick={() => replace()}>{t('batch_register.replace')}</Button>
          )}
          {(status === 'reading' || status === 'queued') && (
            <Button size="small" disabled={disabled} onClick={() => batch.cancel(chartId)}>{t('batch_register.cancel_reading')}</Button>
          )}
          {status === 'waiting' && <Button size="small" disabled={disabled} onClick={() => void batch.imageOnly(chartId)}>{t('batch_register.image_only')}</Button>}
          {status === 'empty' && <small>{t(settings.playEnv ? 'batch_register.individual_env' : 'batch_register.common_env', {
            env: t((settings.playEnv ?? playEnv) === 'AC' ? 'score_attack.player.env_ac' : 'score_attack.player.env_inf'),
          })}</small>}
        </div>
        <Button size="small" color="inherit" className="batchOverridesButton" endIcon={<ExpandMoreIcon />}
          aria-expanded={expanded} aria-controls={id + '-settings'} onClick={() => setExpanded(current => !current)}>
          {t('batch_register.individual_settings')}
        </Button>
      </div>
      <div className="batchOverrides" id={id + '-settings'} hidden={!expanded}>
        <label>{t('score_attack.player.play_env')}
          <select value={settings.playEnv ?? ''} disabled={saving} onChange={event => onSettings({
            ...settings, playEnv: (event.target.value || undefined) as BatchChartSettings['playEnv'],
          })}>
            <option value="">{t(slot.finalized === reading && slot.finalized ? 'batch_register.individual_env' : 'batch_register.common_env', {
              env: t((slot.finalized === reading && slot.finalized ? payload?.playEnv ?? playEnv : playEnv) === 'AC'
                ? 'score_attack.player.env_ac' : 'score_attack.player.env_inf'),
            })}</option>
            {playEnvironments.map(env => <option key={env} value={env}>{t(env === 'AC' ? 'score_attack.player.env_ac' : 'score_attack.player.env_inf')}</option>)}
          </select>
        </label>
        <label>{t('score_attack.player.play_option')}
          <select value={settings.playOption ?? ''} disabled={saving} onChange={event => onSettings({
            ...settings, playOption: (event.target.value || undefined) as BatchChartSettings['playOption'],
          })}>
            <option value="">{t('batch_register.current_option', { option: optionLabel(payload?.playOption ?? 'UNKNOWN') })}</option>
            {batchPlayOptions.map(option => <option key={option} value={option}>{optionLabel(option)}</option>)}
          </select>
        </label>
      </div>
      {slot.error && <Alert severity="error">{t(slot.error)}</Alert>}
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={onPick} />
      <input ref={picker} type="file" accept="image/*" hidden onChange={onPick} />
      {confirmReplace && (
        <Dialog open onClose={() => setConfirmReplace(false)} aria-labelledby={id + '-replace'}>
          <DialogTitle id={id + '-replace'}>{t('batch_register.replace')}</DialogTitle>
          <DialogContent>{t('batch_register.replace_warning')}</DialogContent>
          <DialogActions sx={{ flexWrap: 'wrap' }}>
            <Button onClick={() => setConfirmReplace(false)}>{t('common.cancel')}</Button>
            <Button className="batchCamera" onClick={() => choose('camera')}>{t('batch_register.camera')}</Button>
            <Button onClick={() => choose('file')}>{t('batch_register.pick')}</Button>
          </DialogActions>
        </Dialog>
      )}
      {previewOpen && (
        <Dialog open onClose={() => setPreviewOpen(false)} aria-labelledby={id + '-preview'} maxWidth="md">
          <DialogTitle id={id + '-preview'}>{chart.title}</DialogTitle>
          <DialogContent><img className="batchPreviewImage" src={previewUrl} alt={t('batch_register.preview')} /></DialogContent>
          <DialogActions><Button onClick={() => setPreviewOpen(false)}>{t('common.close')}</Button></DialogActions>
        </Dialog>
      )}
    </article>
  );
}

export const BatchRegisterPage = React.forwardRef<BatchRegisterHandle, Props>(function BatchRegisterPage({ detail, onSaved }, ref) {
  const { t } = useTranslation();
  const services = useAppServices();
  const batch = React.useMemo(() => new BatchRegistration(services, detail), [services, detail]);
  const { charts, loading, loadFailed, player } = React.useSyncExternalStore(batch.subscribe, batch.getSnapshot);
  const [dj, setDj] = React.useState<string>();
  const [env, setEnv] = React.useState<ScoreAttackPlayEnv>();
  const [overrides, setOverrides] = React.useState<Record<number, BatchChartSettings>>({});
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const [savedCount, setSavedCount] = React.useState(0);
  const playEnv = env ?? player.playEnv;
  const djName = dj ?? player.djName;

  React.useEffect(() => {
    void batch.open();
    return batch.stop;
  }, [batch]);

  React.useImperativeHandle(ref, () => ({ leave: () => batch.leave(), reopen: () => { void batch.open(); } }), [batch]);
  const complete = charts.filter(slot => slot.status === 'complete').length;
  const reading = charts.filter(slot => slot.status === 'reading').length;
  const waiting = charts.filter(slot => slot.status === 'waiting').length;
  const queued = charts.filter(slot => slot.status === 'queued' || slot.status === 'preparing').length;
  const paused = charts.filter(slot => slot.status === 'paused').map(slot => slot.chart.chartId);
  const ready = charts.filter(slot => canSaveBatchChart(slot, overrides[slot.chart.chartId])).length;
  const saveLabel = t(ready > 0 && ready === charts.length ? 'batch_register.save_all' : ready > 0 ? 'batch_register.save_ready' : 'batch_register.save',
    { count: ready });

  const save = async () => {
    setError('');
    const length = Array.from(djName.trim()).length;
    if (length < 1 || length > 12) {
      setError(t(length ? 'score_attack.player.dj_name_limit' : 'score_attack.player.dj_name_required'));
      return;
    }
    setSaving(true);
    try {
      const result = await batch.save({ djName, playEnv }, overrides);
      const count = savedCount + result.count;
      setSavedCount(count);
      if (result.failed) setError(t('batch_register.save_failed', { count: result.failed }));
      else if (count) await onSaved(count);
    } catch {
      setError(t('batch_register.return_failed'));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <LinearProgress aria-label={t('common.loading')} />;
  if (loadFailed) return <Alert severity="error" action={<Button onClick={() => void batch.open()}>{t('batch_register.retry_now')}</Button>}>
    {t('score_attack.draft.load_failed')}
  </Alert>;

  const stats = [
    { value: complete, label: t('batch_register.done', { count: complete, total: charts.length }), tone: 'done' },
    { value: reading, label: t('batch_register.reading', { count: reading }), tone: 'reading' },
    { value: queued, label: t('batch_register.queued', { count: queued }), tone: 'queued' },
    { value: waiting, label: t('batch_register.waiting', { count: waiting }), tone: 'paused' },
    { value: paused.length, label: t('batch_register.paused', { count: paused.length }), tone: 'paused' },
  ];
  return (
    <div className="batchRegisterPage">
      <div className="batchRegisterOverview">
        <section className="batchProgress" data-resume={paused.length > 0} aria-label={t('batch_register.progress')}>
          <div className="batchProgressCounts" role="status">
            {stats.filter(stat => stat.tone === 'done' || stat.value > 0).map(stat => (
              <span key={stat.label} data-tone={stat.tone}>{stat.label}</span>
            ))}
          </div>
          <div className="batchProgressTrack" aria-hidden="true">
            {stats.filter(stat => stat.value > 0).map(stat => <span key={stat.label} data-tone={stat.tone} style={{ width: (100 * stat.value / charts.length) + '%' }} />)}
          </div>
          {paused.length > 0 ? (
            <div className="batchResume">
              <span>{t('batch_register.resume_prompt', { count: paused.length })}</span>
              <Button variant="contained" size="small" disabled={saving} onClick={() => batch.resume(paused)}>
                {t('batch_register.resume_all', { count: paused.length })}
              </Button>
            </div>
          ) : (
            <p className="batchProgressHint"><CheckCircleOutlineIcon fontSize="inherit" />{t('batch_register.keep_going')}</p>
          )}
        </section>
        <section className="batchPlayer" aria-label={t('score_attack.player.title')}>
          <label htmlFor="batch-dj-name">{t('score_attack.player.dj_name')}</label>
          <span id="batch-play-env">{t('score_attack.player.play_env')}</span>
          <TextField id="batch-dj-name" size="small" required disabled={saving} value={djName}
            onChange={event => { setDj(event.target.value); setError(''); }} />
          <div role="group" aria-labelledby="batch-play-env" className="batchEnvToggle">
            {playEnvironments.map(value => (
              <Button key={value} size="small" variant={value === playEnv ? 'contained' : 'text'} aria-pressed={value === playEnv}
                disabled={saving} onClick={() => setEnv(value)}>{t(value === 'AC' ? 'score_attack.player.env_ac' : 'score_attack.player.env_inf')}</Button>
            ))}
          </div>
        </section>
      </div>

      <section aria-labelledby="batch-charts">
        <h2 id="batch-charts">{t('batch_register.charts', { count: charts.length })}</h2>
        <div className="batchRegisterGrid">
          {charts.map(slot => (
            <BatchCard key={slot.chart.chartId} slot={slot} batch={batch} playEnv={playEnv} saving={saving}
              settings={overrides[slot.chart.chartId] ?? {}} onSettings={settings => setOverrides(current => ({ ...current, [slot.chart.chartId]: settings }))} />
          ))}
        </div>
      </section>

      <footer className="batchSaveBar" aria-label={t('batch_register.save')}>
        {error && <Alert severity="error">{error}</Alert>}
        <div>
          <p>{t('batch_register.local_notice')}</p>
          <Button variant="contained" disabled={saving || (ready === 0 && savedCount === 0)} onClick={() => void save()}>
            {saving ? t('batch_register.saving') : ready === 0 && savedCount > 0 ? t('batch_register.back') : saveLabel}
          </Button>
        </div>
      </footer>
    </div>
  );
});

export function BatchRegisterOnlineBadge(): React.JSX.Element {
  const { t } = useTranslation();
  return <Chip size="small" label={t('sa_ui.online')} className="batchOnlineBadge" />;
}
