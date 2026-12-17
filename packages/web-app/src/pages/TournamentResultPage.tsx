import React from 'react';
import { Alert, Box, Button, Paper, Stack, Tab, Tabs, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { RankingResponse } from '@iidx/shared';
import { useAppServices } from '../services/context';
import { ScoreAttackClientError } from '../services/score-attack-client';
import { buildScoreAttackResultsPath, readScoreAttackAdminToken } from '../utils/score-attack-route';

export function TournamentResultPage({
  tournamentId,
  onBack,
}: {
  tournamentId: string;
  onBack: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const { scoreAttackClient } = useAppServices();
  const [data, setData] = React.useState<RankingResponse | null>(null);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [tab, setTab] = React.useState('overall');
  React.useEffect(() => {
    let cancelled = false;
    setData(null);
    setError('');
    setTab('overall');
    const token = readScoreAttackAdminToken(tournamentId);
    void scoreAttackClient
      .getResults(tournamentId, token ? { adminToken: token } : {})
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((e: unknown) => {
        if (!cancelled)
          setError(
            e instanceof ScoreAttackClientError && e.code === 'RESULTS_NOT_PUBLIC' ? 'private_results' : 'load_error',
          );
      });
    return () => {
      cancelled = true;
    };
  }, [tournamentId, scoreAttackClient]);
  const url = new URL(buildScoreAttackResultsPath(tournamentId), location.origin).href;
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(url);
      setNotice('copied');
    } catch {
      setNotice('copy_error');
    }
  }
  async function share(): Promise<void> {
    if (!navigator.share) {
      await copy();
      return;
    }
    try {
      await navigator.share({
        title: data?.tournament.title ?? '',
        text: data?.tournament.hashtag ? `#${data.tournament.hashtag.replace(/^#/, '')}` : '',
        url,
      });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setNotice('share_error');
    }
  }
  const ranking = data?.songRankings.find((r) => r.song.id === tab);
  const signed = (value: number | null) => (value === null ? '—' : value > 0 ? `+${value}` : String(value));
  return (
    <Stack
      className="page"
      spacing={2}
      sx={{ maxWidth: 800, width: '100%', mx: 'auto', minWidth: 0, overflowWrap: 'anywhere' }}
    >
      <Button onClick={onBack} sx={{ alignSelf: 'flex-start' }}>
        {t('sa_ui.back')}
      </Button>
      {error ? (
        <Alert severity={error === 'private_results' ? 'info' : 'error'}>{t(`sa_ui.${error}`)}</Alert>
      ) : !data ? (
        <Typography role="status">{t('sa_ui.loading')}</Typography>
      ) : (
        <>
          {!data.tournament.isResultPublic && <Alert severity="info">{t('sa_ui.preview')}</Alert>}
          <Typography variant="h5" sx={{ overflowWrap: 'anywhere' }}>
            {data.tournament.title}
          </Typography>
          <Typography variant="body2">
            {t('sa_ui.period', { start: data.tournament.startDate, end: data.tournament.endDate })}
          </Typography>
          <Typography sx={{ overflowWrap: 'anywhere' }}>
            {data.tournament.hashtag ? `#${data.tournament.hashtag.replace(/^#/, '')}` : ''}
          </Typography>
          <Typography>
            {t('sa_ui.result_counts', {
              participants: data.tournament.participantCount,
              submissions: data.tournament.approvedSubmissionCount,
            })}
          </Typography>
          {data.tournament.ruleSummary && <Typography variant="body2">{data.tournament.ruleSummary}</Typography>}
          <Stack direction="row" spacing={1}>
            <Button variant="outlined" onClick={() => void copy()}>
              {t('sa_ui.copy_results')}
            </Button>
            <Button variant="outlined" onClick={() => void share()}>
              {t('sa_ui.share')}
            </Button>
          </Stack>
          {notice && <Alert severity={notice === 'copied' ? 'success' : 'error'}>{t(`sa_ui.${notice}`)}</Alert>}
          <Tabs
            value={tab}
            onChange={(_, value: string) => setTab(value)}
            variant="scrollable"
            scrollButtons="auto"
            aria-label={t('sa_ui.rankings')}
          >
            <Tab value="overall" label={t('sa_ui.overall')} />
            {data.songRankings.map(({ song }) => (
              <Tab key={song.id} value={song.id} label={song.title} />
            ))}
          </Tabs>
          <Box role="tabpanel">
            <Stack spacing={1.5}>
              {data.tournament.approvedSubmissionCount === 0 ? (
                <Typography>{t('sa_ui.empty_results')}</Typography>
              ) : tab === 'overall' ? (
                data.overallRanking.map((entry, index) => (
                  <Paper variant="outlined" key={index} sx={{ p: 2 }}>
                    <Typography variant="h6">
                      {t('sa_ui.rank_name', { rank: entry.rank, name: entry.djName })}
                    </Typography>
                    <Typography variant="h5">{t('sa_ui.total_score', { score: entry.totalExScore })}</Typography>
                    <Typography variant="body2">
                      {t('sa_ui.songs_count', { count: entry.participatedSongs })}
                    </Typography>
                    {entry.songBreakdown.map((part) => (
                      <Typography key={part.songId} variant="body2" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
                        {t('sa_ui.breakdown', {
                          song: data.songRankings.find((r) => r.song.id === part.songId)?.song.title ?? '—',
                          score: part.exScore,
                          rank: part.rank,
                        })}
                      </Typography>
                    ))}
                  </Paper>
                ))
              ) : (
                ranking && (
                  <>
                    <Typography variant="subtitle2">
                      {ranking.song.playStyle} / {ranking.song.difficulty} / {ranking.song.level}
                    </Typography>
                    {ranking.song.ruleType === 'miss_count' && (
                      <Typography variant="body2">{t('sa_ui.miss_rule')}</Typography>
                    )}
                    {ranking.entries.length === 0 && <Typography>{t('sa_ui.empty_results')}</Typography>}
                    {ranking.entries.map((entry) => (
                      <Paper variant="outlined" key={entry.submissionId} sx={{ p: 2 }}>
                        <Typography variant="h6">
                          {t('sa_ui.rank_name', { rank: entry.rank, name: entry.djName })}
                        </Typography>
                        <Typography variant="body2">
                          {entry.playEnv ?? '—'} · {entry.playOption ?? '—'}
                        </Typography>
                        <Typography variant={ranking.song.ruleType === 'ex_score' ? 'h5' : 'body1'}>
                          {t('sa_ui.score_value', { score: entry.exScore })}
                        </Typography>
                        <Typography variant="body2">
                          {t('sa_ui.score_refs', {
                            max: signed(entry.maxDiff),
                            aaa: signed(entry.aaaDiff),
                            grade: entry.rankGrade ?? '—',
                          })}
                        </Typography>
                        <Typography variant={ranking.song.ruleType === 'miss_count' ? 'h5' : 'body1'}>
                          {t('sa_ui.miss_value', { value: entry.missCount ?? '—' })}
                        </Typography>
                        <Typography variant="body2">
                          {t('sa_ui.diff_above', { diff: signed(entry.diffFromAbove) })}
                        </Typography>
                      </Paper>
                    ))}
                  </>
                )
              )}
            </Stack>
          </Box>
        </>
      )}
    </Stack>
  );
}
