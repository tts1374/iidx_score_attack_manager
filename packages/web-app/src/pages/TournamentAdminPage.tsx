import React from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  Paper,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import {
  validateSubmissionBounds,
  type ScoreAttackTournament,
  type SubmissionRecord,
  type ScoreAttackSong,
  type ScoreAttackAdminSubmissionsResponse,
} from '@iidx/shared';
import { useAppServices } from '../services/context';
import { ScoreAttackClientError } from '../services/score-attack-client';
import {
  buildScoreAttackResultsPath,
  readScoreAttackAdminToken,
  scoreAttackAdminTokenKey,
} from '../utils/score-attack-route';

function Evidence({
  imageUrl,
  token,
  onError,
}: {
  imageUrl: string | null;
  token: string;
  onError: (error: unknown) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { scoreAttackClient } = useAppServices();
  const [url, setUrl] = React.useState<string | null>(null);
  const [error, setError] = React.useState('');
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    let cancelled = false;
    let objectUrl: string | undefined;
    setUrl(null);
    setError('');
    setOpen(false);
    if (imageUrl)
      void scoreAttackClient
        .fetchEvidenceImage(imageUrl, token)
        .then((blob) => {
          if (cancelled) return;
          objectUrl = URL.createObjectURL(blob);
          setUrl(objectUrl);
        })
        .catch((e: unknown) => {
          if (cancelled) return;
          onError(e);
          setError(e instanceof ScoreAttackClientError && e.code === 'IMAGE_EXPIRED' ? 'image_expired' : 'image_error');
        });
    else setError('image_expired');
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [imageUrl, token, scoreAttackClient, onError]);
  return (
    <>
      {error ? (
        <Alert severity="info">{t(`sa_ui.${error}`)}</Alert>
      ) : url ? (
        <Button
          onClick={() => setOpen(true)}
          sx={{ p: 0, display: 'block', width: '100%' }}
          aria-label={t('sa_ui.enlarge')}
        >
          <Box
            component="img"
            src={url}
            alt={t('sa_ui.evidence')}
            sx={{
              display: 'block',
              width: '100%',
              maxHeight: 200,
              objectFit: 'contain',
              bgcolor: 'action.hover',
              borderRadius: 1,
            }}
          />
        </Button>
      ) : (
        <Typography role="status">{t('sa_ui.loading')}</Typography>
      )}
      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="lg" fullWidth>
        <DialogTitle>{t('sa_ui.evidence')}</DialogTitle>
        <DialogContent>
          {url && <Box component="img" src={url} alt={t('sa_ui.evidence')} sx={{ width: '100%' }} />}
          <Button onClick={() => setOpen(false)}>{t('common.close')}</Button>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ReviewCard({
  item,
  song,
  token,
  onReview,
  onError,
}: {
  item: SubmissionRecord;
  song: ScoreAttackSong;
  token: string;
  onReview: (item: SubmissionRecord) => void;
  onError: (e: unknown) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { scoreAttackClient } = useAppServices();
  const [ex, setEx] = React.useState(item.exScore === null ? '' : String(item.exScore));
  const [miss, setMiss] = React.useState(
    item.exScore === null || item.missCount === null ? '' : String(item.missCount),
  );
  const [note, setNote] = React.useState(item.reviewNote ?? '');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(false);
  const valid =
    ex.trim() !== '' &&
    (song.ruleType !== 'miss_count' || miss.trim() !== '') &&
    validateSubmissionBounds({
      exScore: Number(ex),
      missCount: miss.trim() === '' ? null : Number(miss),
      notes: song.notes ?? null,
    }).ok;
  const unchanged = Number(ex) === item.exScore && (miss === '' ? null : Number(miss)) === item.missCount;
  async function review(status: 'approved' | 'rejected'): Promise<void> {
    if (busy || (status === 'approved' && !valid)) return;
    setBusy(true);
    setError(false);
    try {
      const result = await scoreAttackClient.reviewSubmission(item.tournamentId, item.id, token, {
        status,
        ...(status === 'approved' ? { exScore: Number(ex), missCount: miss === '' ? null : Number(miss) } : {}),
        reviewNote: note,
      });
      onReview(result.submission);
    } catch (e) {
      onError(e);
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const pending = item.status === 'needs_review';
  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Stack spacing={2}>
        <Chip
          sx={{
            alignSelf: 'flex-start',
            maxWidth: '100%',
            ...(pending
              ? {
                  bgcolor: item.exScore === null ? 'var(--danger-bg)' : 'var(--warn-bg)',
                  color: item.exScore === null ? 'var(--danger)' : 'var(--warn)',
                }
              : {}),
          }}
          color={
            pending ? (item.exScore === null ? 'error' : 'warning') : item.status === 'approved' ? 'success' : 'default'
          }
          label={t(`sa_ui.${pending ? (item.exScore === null ? 'manual' : 'read_values') : item.status}`)}
        />
        <Box>
          <Typography variant="h6" sx={{ overflowWrap: 'anywhere' }}>
            {song.title}
          </Typography>
          <Typography variant="body2">
            {song.playStyle} / {song.difficulty} / {song.level}
          </Typography>
          <Typography>
            {item.djName} · {item.playEnv ?? '—'} · {item.playOption ?? '—'}
          </Typography>
        </Box>
        <Evidence imageUrl={item.imageUrl} token={token} onError={onError} />
        {pending && item.exScore === null && <Typography variant="body2">{t('sa_ui.enter_from_image')}</Typography>}
        <Stack direction="row" spacing={1}>
          <TextField
            fullWidth
            required
            label={t('sa_ui.ex_score')}
            type="number"
            value={ex}
            onChange={(e) => setEx(e.target.value)}
            slotProps={{ htmlInput: { min: 0, step: 1 } }}
          />
          <TextField
            fullWidth
            required={song.ruleType === 'miss_count'}
            label={t('sa_ui.miss_count')}
            type="number"
            value={miss}
            onChange={(e) => setMiss(e.target.value)}
            slotProps={{ htmlInput: { min: 0, step: 1 } }}
          />
        </Stack>
        {!valid && ex !== '' && (
          <Typography color="error" variant="body2">
            {t('sa_ui.invalid_score')}
          </Typography>
        )}
        <TextField
          label={t('sa_ui.note')}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          slotProps={{ htmlInput: { maxLength: 200 } }}
          multiline
        />
        {error && <Alert severity="error">{t('sa_ui.save_error')}</Alert>}
        <Button variant="contained" color="success" disabled={busy || !valid} onClick={() => void review('approved')}>
          {t(
            `sa_ui.${pending && item.exScore !== null ? (unchanged ? 'approve_unchanged' : 'approve_corrected') : 'approve'}`,
          )}
        </Button>
        <Button color="error" variant="outlined" disabled={busy} onClick={() => void review('rejected')}>
          {t('sa_ui.reject')}
        </Button>
      </Stack>
    </Paper>
  );
}

export function TournamentAdminPage({
  tournamentId,
  onBack,
}: {
  tournamentId: string;
  onBack: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { scoreAttackClient } = useAppServices();
  const token = readScoreAttackAdminToken(tournamentId);
  const [input, setInput] = React.useState('');
  const [unauthorized, setUnauthorized] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const [tournament, setTournament] = React.useState<ScoreAttackTournament | null>(null);
  const [data, setData] = React.useState<ScoreAttackAdminSubmissionsResponse | null>(null);
  const [status, setStatus] = React.useState('all');
  const [songId, setSongId] = React.useState('all');
  const [error, setError] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const authError = React.useCallback((e: unknown) => {
    if (e instanceof ScoreAttackClientError && (e.status === 401 || e.status === 403)) setUnauthorized(true);
  }, []);
  React.useEffect(() => {
    let cancelled = false;
    setTournament(null);
    setData(null);
    setError('');
    setUnauthorized(false);
    if (token)
      void Promise.all([
        scoreAttackClient.getTournament(tournamentId),
        scoreAttackClient.listAdminSubmissions(tournamentId, token),
      ])
        .then(([info, list]) => {
          if (cancelled) return;
          setTournament(info.tournament);
          setData(list);
          setStatus(list.counts.needsReview > 0 ? 'needs_review' : 'all');
        })
        .catch((e: unknown) => {
          if (!cancelled) {
            authError(e);
            setError('load_error');
          }
        });
    return () => {
      cancelled = true;
    };
  }, [token, tournamentId, scoreAttackClient, authError, attempt]);
  async function copyResultsUrl(): Promise<void> {
    try {
      await navigator.clipboard.writeText(new URL(buildScoreAttackResultsPath(tournamentId), location.origin).href);
      setError('copied');
    } catch {
      setError('copy_error');
    }
  }
  async function settings(key: 'isAcceptingSubmissions' | 'isResultPublic', value: boolean): Promise<void> {
    if (!tournament || !token || saving) return;
    const previous = tournament;
    setTournament({ ...tournament, [key]: value });
    setSaving(true);
    setError('');
    try {
      const result = await scoreAttackClient.updateAdminSettings(tournamentId, token, { [key]: value });
      setTournament(result.tournament);
    } catch (e) {
      setTournament(previous);
      authError(e);
      setError('save_error');
    } finally {
      setSaving(false);
    }
  }
  function reviewed(item: SubmissionRecord): void {
    setData((current) => {
      if (!current) return current;
      const items = current.items.map((old) => (old.id === item.id ? item : old));
      return {
        items,
        counts: {
          total: items.length,
          needsReview: items.filter((i) => i.status === 'needs_review').length,
          approved: items.filter((i) => i.status === 'approved').length,
          rejected: items.filter((i) => i.status === 'rejected').length,
        },
      };
    });
  }
  return (
    <Stack
      className="page"
      spacing={2}
      sx={{ maxWidth: 800, mx: 'auto', width: '100%', minWidth: 0, overflowWrap: 'anywhere' }}
    >
      <Button onClick={onBack} sx={{ alignSelf: 'flex-start' }}>
        {t('sa_ui.back')}
      </Button>
      {!token || unauthorized ? (
        <Stack
          component="form"
          spacing={2}
          onSubmit={(e) => {
            e.preventDefault();
            if (!input.trim()) return;
            try {
              sessionStorage.setItem(scoreAttackAdminTokenKey(tournamentId), input.trim());
              setUnauthorized(false);
              setAttempt((value) => value + 1);
              setInput('');
            } catch {
              setError('storage_error');
            }
          }}
        >
          <Alert severity="info">{t('sa_ui.reopen_admin')}</Alert>
          <TextField
            type="password"
            label={t('sa_ui.admin_token')}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            autoComplete="off"
          />
          <Button type="submit" variant="contained" disabled={!input.trim()}>
            {t('sa_ui.open')}
          </Button>
          {error === 'storage_error' && <Alert severity="error">{t('sa_ui.storage_error')}</Alert>}
        </Stack>
      ) : (
        <>
          {error && (
            <Alert severity={error === 'copied' ? 'success' : 'error'}>
              {t(error === 'load_error' ? 'sa_ui.admin_load_error' : `sa_ui.${error}`)}
            </Alert>
          )}
          {!data || !tournament ? (
            error === 'load_error' ? (
              <Button variant="outlined" onClick={() => setAttempt((n) => n + 1)} sx={{ alignSelf: 'flex-start' }}>
                {t('common.reload')}
              </Button>
            ) : (
              <Typography role="status">{t('sa_ui.loading')}</Typography>
            )
          ) : (
            <>
              <Typography variant="h6">{tournament.title}</Typography>
              <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 1 }}>
                {(['total', 'needsReview', 'approved', 'rejected'] as const).map((key) => (
                  <Paper
                    key={key}
                    variant="outlined"
                    sx={{ p: 1.5, bgcolor: key === 'needsReview' ? 'var(--warn-bg)' : undefined }}
                  >
                    <Typography variant="body2">{t(`sa_ui.${key}`)}</Typography>
                    <Typography variant="h5" color={key === 'needsReview' ? 'warning.main' : undefined}>
                      {data.counts[key]}
                    </Typography>
                  </Paper>
                ))}
              </Box>
              <Paper variant="outlined" sx={{ p: 2 }}>
                <Stack>
                  <FormControlLabel
                    control={
                      <Switch
                        checked={tournament.isAcceptingSubmissions}
                        disabled={saving}
                        onChange={(_, checked) => void settings('isAcceptingSubmissions', checked)}
                      />
                    }
                    label={t('sa_ui.accepting')}
                  />
                  <FormControlLabel
                    control={
                      <Switch
                        checked={tournament.isResultPublic}
                        disabled={saving}
                        onChange={(_, checked) => void settings('isResultPublic', checked)}
                      />
                    }
                    label={t('sa_ui.public_results')}
                  />
                  <Button onClick={() => void copyResultsUrl()}>
                    {t('sa_ui.copy_results')}
                  </Button>
                </Stack>
              </Paper>
              <TextField select label={t('sa_ui.status')} value={status} onChange={(e) => setStatus(e.target.value)}>
                {['needs_review', 'all', 'approved', 'rejected'].map((key) => (
                  <MenuItem key={key} value={key}>
                    {t(`sa_ui.${key}`)}
                  </MenuItem>
                ))}
              </TextField>
              <TextField select label={t('sa_ui.song')} value={songId} onChange={(e) => setSongId(e.target.value)}>
                <MenuItem value="all">{t('sa_ui.all')}</MenuItem>
                {tournament.songs.map((song) => (
                  <MenuItem key={song.id} value={song.id}>
                    {song.title}
                  </MenuItem>
                ))}
              </TextField>
              {data.items
                .filter((i) => (status === 'all' || i.status === status) && (songId === 'all' || i.songId === songId))
                .map((item) => {
                  const song = tournament.songs.find((s) => s.id === item.songId);
                  return song ? (
                    <ReviewCard
                      key={`${item.id}:${item.updatedAt}:${item.status}`}
                      item={item}
                      song={song}
                      token={token}
                      onReview={reviewed}
                      onError={authError}
                    />
                  ) : null;
                })}
              {!data.items.some(
                (i) => (status === 'all' || i.status === status) && (songId === 'all' || i.songId === songId),
              ) && <Typography>{t('sa_ui.empty_queue')}</Typography>}
            </>
          )}
        </>
      )}
    </Stack>
  );
}
