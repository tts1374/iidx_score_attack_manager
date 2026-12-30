import React from 'react';
import { Alert, Box, Button, Paper, Stack, Tab, Tabs, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { RankingResponse } from '@iidx/shared';
import { useAppServices } from '../services/context';
import { ScoreAttackClientError } from '../services/score-attack-client';
import { buildScoreAttackResultsPath, readScoreAttackAdminToken } from '../utils/score-attack-route';

const signed = (value: number | null) => (value === null ? '—' : value > 0 ? `+${value}` : String(value));
const numeric = { fontVariantNumeric: 'tabular-nums' };
const card = { borderRadius: '16px', boxShadow: 'var(--shadow)', overflow: 'hidden', minWidth: 0 };
const medal = (rank: number) => (rank === 1 ? 'gold' : rank === 2 ? 'silver' : rank === 3 ? 'bronze' : 'neutral');
const tone = (rank: number) => ({
  color: `var(--result-${medal(rank)}-text)`,
  bgcolor: `var(--result-${medal(rank)}-bg)`,
  borderColor: `var(--result-${medal(rank)}-border)`,
});
const pill = {
  display: 'inline-block',
  px: 0.75,
  py: 0.25,
  borderRadius: '6px',
  fontSize: 11,
  fontWeight: 700,
  lineHeight: 1.5,
};

function RankBadge({ rank }: { rank: number }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Box
      sx={{
        ...tone(rank),
        ...(rank <= 3 ? { bgcolor: `var(--result-${medal(rank)}-text)`, color: 'var(--result-badge-ink)' } : {}),
        ...numeric,
        borderRadius: '10px',
        minWidth: 30,
        minHeight: 32,
        px: 0.5,
        display: 'grid',
        placeItems: 'center',
        fontWeight: 800,
        fontSize: 17,
      }}
    >
      {t('sa_ui.result_rank', { rank })}
    </Box>
  );
}

function OverallRow({
  entry,
  data,
}: {
  entry: RankingResponse['overallRanking'][number];
  data: RankingResponse;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [expanded, setExpanded] = React.useState(entry.rank === 1);
  const id = React.useId();
  return (
    <Box
      component="li"
      sx={{
        p: 1.5,
        listStyle: 'none',
        borderTop: '1px solid',
        borderColor: 'divider',
        bgcolor: entry.rank === 1 ? 'var(--result-gold-wash)' : undefined,
      }}
    >
      <Box sx={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr) auto', gap: 1, alignItems: 'start' }}>
        <RankBadge rank={entry.rank} />
        <Box sx={{ minWidth: 0 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
            <Typography sx={{ fontWeight: 800 }}>{entry.djName}</Typography>
            {[entry.playEnv, entry.playOption].filter(Boolean).map((value) => (
              <Box component="span" key={value} sx={{ ...pill, bgcolor: 'action.selected', color: 'text.secondary' }}>
                {value}
              </Box>
            ))}
          </Box>
          <Typography variant="caption" sx={{ ...numeric, color: 'text.secondary' }}>
            {t('sa_ui.result_song_count', { count: entry.participatedSongs, total: data.songRankings.length })}
            {entry.maxDiff !== null && <> · {t('sa_ui.result_max', { value: signed(entry.maxDiff) })}</>}
          </Typography>
        </Box>
        <Box sx={{ textAlign: 'right', ...numeric }}>
          <Typography sx={{ fontSize: 21, fontWeight: 800, lineHeight: 1.2 }}>
            {entry.totalExScore.toLocaleString()}
          </Typography>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {entry.rank === 1 ? t('sa_ui.result_leader') : t('sa_ui.diff_above', { diff: signed(entry.diffFromAbove) })}
          </Typography>
        </Box>
      </Box>
      {entry.songBreakdown.length > 0 && (
        <>
          <Button
            size="small"
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => setExpanded(!expanded)}
            sx={{ display: 'flex', ml: 'auto', fontSize: 11, minHeight: 32 }}
          >
            {t(expanded ? 'sa_ui.result_hide_breakdown' : 'sa_ui.result_show_breakdown')}
          </Button>
          {expanded && (
            <Box
              id={id}
              sx={{
                display: 'grid',
                gridTemplateColumns: `repeat(${Math.min(3, entry.songBreakdown.length)}, minmax(0, 1fr))`,
                gap: 0.5,
              }}
            >
              {entry.songBreakdown.map((part) => (
                <Box
                  key={part.songId}
                  sx={{
                    p: 0.75,
                    border: '1px solid',
                    borderColor: 'divider',
                    borderRadius: '8px',
                    bgcolor: 'var(--surface-2)',
                    minWidth: 0,
                  }}
                >
                  <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', fontSize: 10 }}>
                    {data.songRankings.find((r) => r.song.id === part.songId)?.song.title ?? '—'}
                  </Typography>
                  <Box
                    sx={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 0.5, ...numeric }}
                  >
                    <Typography variant="body2" sx={{ fontWeight: 800 }}>
                      {part.exScore}
                    </Typography>
                    <Typography variant="caption" color="primary">
                      {t('sa_ui.result_rank', { rank: part.rank })}
                    </Typography>
                  </Box>
                </Box>
              ))}
            </Box>
          )}
        </>
      )}
    </Box>
  );
}

export function TournamentResultPage({
  tournamentId,
  onBack,
}: {
  tournamentId: string;
  onBack: () => void;
}): React.JSX.Element {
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
  const podium = data?.overallRanking.slice(0, 3) ?? [];
  const podiumOrder = podium.length === 3 ? [1, 0, 2] : podium.map((_, index) => index);
  return (
    <Stack
      spacing={2}
      sx={{
        maxWidth: 800,
        width: '100%',
        mx: 'auto',
        minWidth: 0,
        overflowWrap: 'anywhere',
        '--result-badge-ink': '#ffffff',
        '--result-gold-text': '#92400e',
        '--result-gold-bg': '#fef3c7',
        '--result-gold-border': '#d38b00',
        '--result-gold-wash': '#fffbf2',
        '--result-silver-text': '#475569',
        '--result-silver-bg': '#e9edf3',
        '--result-silver-border': '#94a3b8',
        '--result-bronze-text': '#9a3412',
        '--result-bronze-bg': '#fff0df',
        '--result-bronze-border': '#ea7b26',
        '--result-neutral-text': 'var(--text-muted)',
        '--result-neutral-bg': 'var(--surface-3)',
        '--result-neutral-border': 'var(--border)',
        '@media (prefers-color-scheme: dark)': {
          '--result-badge-ink': '#101826',
          '--result-gold-text': '#ffe082',
          '--result-gold-bg': '#493c24',
          '--result-gold-border': '#b88b17',
          '--result-gold-wash': '#373329',
          '--result-silver-text': '#e2e8f0',
          '--result-silver-bg': '#343d4a',
          '--result-silver-border': '#7c8b9e',
          '--result-bronze-text': '#ffbd91',
          '--result-bronze-bg': '#443128',
          '--result-bronze-border': '#c7753c',
        },
      }}
    >
      <Button onClick={onBack} startIcon={<span aria-hidden="true">←</span>} sx={{ alignSelf: 'flex-start' }}>
        {t('sa_ui.back')}
      </Button>
      {error ? (
        <Alert severity={error === 'private_results' ? 'info' : 'error'}>{t(`sa_ui.${error}`)}</Alert>
      ) : !data ? (
        <Typography role="status">{t('sa_ui.loading')}</Typography>
      ) : (
        <>
          <Paper
            component="header"
            sx={{
              ...card,
              p: 2,
              color: '#fff',
              background: 'linear-gradient(125deg, #101a31 0%, #1c326f 65%, #1d4ed8 100%)',
              border: '1px solid #ffffff26',
              boxShadow: '0 6px 20px #0f17241a',
            }}
          >
            <Stack spacing={1.5}>
              <Box
                sx={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 1,
                  flexWrap: 'wrap',
                }}
              >
                <Box
                  component="span"
                  sx={{
                    fontSize: 11,
                    fontWeight: 800,
                    letterSpacing: 0.8,
                    color: data.tournament.isResultPublic ? '#a9d0ff' : '#ffe082',
                    bgcolor: data.tournament.isResultPublic ? undefined : '#493c24',
                    borderRadius: '6px',
                    p: data.tournament.isResultPublic ? 0 : 0.5,
                  }}
                >
                  {t(data.tournament.isResultPublic ? 'sa_ui.result_final' : 'sa_ui.preview')}
                </Box>
                <Typography variant="caption" sx={{ ...numeric, color: '#d9e6ff', fontSize: 11 }}>
                  {t('sa_ui.period', { start: data.tournament.startDate, end: data.tournament.endDate })}
                </Typography>
              </Box>
              <Typography
                component="h1"
                sx={{ fontSize: 24, fontWeight: 800, lineHeight: 1.35, overflowWrap: 'anywhere' }}
              >
                {data.tournament.title}
              </Typography>
              {(data.tournament.hashtag || data.tournament.organizerName) && (
                <Typography variant="body2" sx={{ color: '#d9e6ff' }}>
                  {[
                    data.tournament.hashtag ? `#${data.tournament.hashtag.replace(/^#/, '')}` : null,
                    data.tournament.organizerName
                      ? t('sa_ui.result_organizer', { name: data.tournament.organizerName })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Typography>
              )}
              {data.tournament.ruleSummary && (
                <Typography variant="caption" sx={{ color: '#d9e6ff' }}>
                  {data.tournament.ruleSummary}
                </Typography>
              )}
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
                {[
                  t('sa_ui.result_participants', { count: data.tournament.participantCount }),
                  t('sa_ui.result_submissions', { count: data.tournament.approvedSubmissionCount }),
                  t('sa_ui.result_songs', { count: data.songRankings.length }),
                ].map((label) => (
                  <Box
                    key={label}
                    component="span"
                    sx={{
                      px: 1,
                      py: 0.75,
                      fontSize: 12,
                      fontWeight: 700,
                      ...numeric,
                      borderRadius: '10px',
                      bgcolor: '#ffffff14',
                      border: '1px solid #ffffff40',
                    }}
                  >
                    {label}
                  </Box>
                ))}
              </Box>
              <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1 }}>
                <Button
                  variant="outlined"
                  aria-label={t('sa_ui.copy_results')}
                  onClick={() => void copy()}
                  sx={{
                    color: '#fff',
                    bgcolor: '#ffffff14',
                    borderColor: '#ffffff66',
                    '&:hover': { bgcolor: '#ffffff26', borderColor: '#fff' },
                  }}
                >
                  {t('sa_ui.result_copy')}
                </Button>
                <Button
                  variant="contained"
                  onClick={() => void share()}
                  sx={{
                    '&.MuiButton-contained': { bgcolor: '#fff', color: '#182e66', '&:hover': { bgcolor: '#e9efff' } },
                  }}
                >
                  {t('sa_ui.result_share')}
                </Button>
              </Box>
            </Stack>
          </Paper>
          {notice && <Alert severity={notice === 'copied' ? 'success' : 'error'}>{t(`sa_ui.${notice}`)}</Alert>}
          {!data.tournament.isResultPublic && <Alert severity="info">{t('sa_ui.preview')}</Alert>}
          <Tabs
            value={tab}
            onChange={(_, value: string) => setTab(value)}
            variant="scrollable"
            scrollButtons="auto"
            aria-label={t('sa_ui.rankings')}
            sx={{
              minHeight: 40,
              minWidth: 0,
              '& .MuiTabs-indicator': { display: 'none' },
              '& .MuiTabs-list': { gap: 0.75 },
              '& .MuiTab-root': {
                minHeight: 40,
                minWidth: 58,
                maxWidth: 240,
                px: 1.5,
                py: 0.75,
                borderRadius: '24px',
                border: '1px solid',
                borderColor: 'divider',
                bgcolor: 'background.paper',
                color: 'text.secondary',
                fontWeight: 700,
                textTransform: 'none',
              },
              '& .MuiTab-root.Mui-selected': {
                bgcolor: 'primary.main',
                color: 'primary.contrastText',
                borderColor: 'primary.main',
              },
            }}
          >
            <Tab
              id="result-tab-overall"
              aria-controls="result-panel"
              value="overall"
              label={t('sa_ui.result_overall')}
            />
            {data.songRankings.map(({ song }) => (
              <Tab
                key={song.id}
                id={`result-tab-${song.id}`}
                aria-controls="result-panel"
                value={song.id}
                label={song.title}
              />
            ))}
          </Tabs>
          <Box role="tabpanel" id="result-panel" aria-labelledby={`result-tab-${tab}`}>
            {data.tournament.approvedSubmissionCount === 0 ||
            (tab === 'overall' && data.overallRanking.length === 0) ? (
              <Paper variant="outlined" sx={{ ...card, p: 3 }}>
                <Typography>{t('sa_ui.empty_results')}</Typography>
              </Paper>
            ) : tab === 'overall' ? (
              <Stack spacing={2}>
                <Box
                  component="section"
                  aria-label={t('sa_ui.result_podium')}
                  sx={{
                    display: 'grid',
                    gridTemplateColumns: `repeat(${podium.length}, minmax(0, 1fr))`,
                    gap: 0.75,
                    alignItems: 'end',
                    maxWidth: podium.length === 1 ? 240 : undefined,
                    width: '100%',
                    mx: 'auto',
                  }}
                >
                  {podiumOrder.map((index) => {
                    const entry = podium[index]!;
                    return (
                      <Paper
                        key={index}
                        variant="outlined"
                        sx={{
                          ...card,
                          ...tone(entry.rank),
                          p: 1,
                          pt: entry.rank === 1 ? 2 : 1.5,
                          textAlign: 'center',
                          borderWidth: entry.rank === 1 ? 2 : 1,
                        }}
                      >
                        <Box sx={{ ...pill, ...tone(entry.rank), border: '1px solid', borderRadius: '16px' }}>
                          {t('sa_ui.result_rank', { rank: entry.rank })}
                        </Box>
                        <Typography sx={{ fontWeight: 800, fontSize: 14, mt: 1 }}>{entry.djName}</Typography>
                        <Typography sx={{ fontSize: 23, fontWeight: 800, my: 0.5, ...numeric }}>
                          {entry.totalExScore.toLocaleString()}
                        </Typography>
                        <Typography variant="caption" sx={{ display: 'block', fontSize: 10, ...numeric }}>
                          {entry.rank === 1 && entry.maxDiff !== null
                            ? t('sa_ui.result_max', { value: signed(entry.maxDiff) })
                            : entry.diffFromAbove !== null
                              ? signed(entry.diffFromAbove)
                              : '—'}
                        </Typography>
                        <Typography variant="caption" sx={{ fontSize: 10 }}>
                          {t('sa_ui.result_song_count', {
                            count: entry.participatedSongs,
                            total: data.songRankings.length,
                          })}
                        </Typography>
                      </Paper>
                    );
                  })}
                </Box>
                <Paper variant="outlined" sx={card}>
                  <Box
                    sx={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 1,
                      p: 1.5,
                      bgcolor: 'var(--surface-2)',
                      color: 'text.secondary',
                    }}
                  >
                    <Typography variant="caption">
                      {t('sa_ui.result_all_ranks', { count: data.overallRanking.length })}
                    </Typography>
                    <Typography variant="caption" sx={{ fontWeight: 700 }}>
                      {t('sa_ui.result_total')}
                    </Typography>
                  </Box>
                  <Box component="ol" sx={{ p: 0, m: 0 }}>
                    {data.overallRanking.map((entry, index) => (
                      <OverallRow key={`${tournamentId}-${index}`} entry={entry} data={data} />
                    ))}
                  </Box>
                </Paper>
              </Stack>
            ) : (
              ranking && (
                <Stack spacing={1.5}>
                  <Paper
                    variant="outlined"
                    sx={{
                      ...card,
                      p: 1.5,
                      borderLeft: '4px solid',
                      '--result-difficulty': `var(--difficulty-${ranking.song.difficulty.toLowerCase()}-active)`,
                      borderLeftColor: 'var(--result-difficulty)',
                    }}
                  >
                    <Box
                      sx={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'start',
                        gap: 1,
                        flexWrap: 'wrap',
                        mb: 0.75,
                      }}
                    >
                      <Typography component="h2" sx={{ fontWeight: 800, fontSize: 17 }}>
                        {ranking.song.title}
                      </Typography>
                      <Box
                        component="span"
                        sx={{
                          ...pill,
                          color: 'var(--result-difficulty)',
                          bgcolor: 'color-mix(in srgb, var(--result-difficulty) 12%, var(--surface))',
                          border: '1px solid',
                          flexShrink: 0,
                        }}
                      >
                        {t('sa_ui.result_chart', {
                          style: ranking.song.playStyle,
                          difficulty: ranking.song.difficulty,
                          level: ranking.song.level,
                        })}
                      </Box>
                    </Box>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.25, ...numeric, color: 'text.secondary' }}>
                      <Typography variant="caption">
                        {t(ranking.song.ruleType === 'ex_score' ? 'sa_ui.result_ex_rule' : 'sa_ui.result_miss_rule')}
                      </Typography>
                      {ranking.song.maxScore !== null && (
                        <Typography variant="caption">
                          {t('sa_ui.result_max', { value: ranking.song.maxScore })}
                        </Typography>
                      )}
                      {ranking.song.aaaThreshold !== null && (
                        <Typography variant="caption">
                          {t('sa_ui.result_aaa', { value: ranking.song.aaaThreshold })}
                        </Typography>
                      )}
                    </Box>
                    {ranking.song.ruleType === 'miss_count' && (
                      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                        {t('sa_ui.miss_rule')}
                      </Typography>
                    )}
                  </Paper>
                  {ranking.entries.length === 0 ? (
                    <Paper variant="outlined" sx={{ ...card, p: 3 }}>
                      {t('sa_ui.empty_results')}
                    </Paper>
                  ) : (
                    <Paper variant="outlined" sx={card}>
                      <Box
                        sx={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          gap: 1,
                          p: 1.5,
                          bgcolor: 'var(--surface-2)',
                          color: 'text.secondary',
                        }}
                      >
                        <Typography variant="caption">
                          {t('sa_ui.result_song_ranks', { count: ranking.entries.length })}
                        </Typography>
                        <Typography variant="caption" sx={{ fontWeight: 700 }}>
                          {t(
                            ranking.song.ruleType === 'ex_score'
                              ? 'sa_ui.result_ex_column'
                              : 'sa_ui.result_miss_column',
                          )}
                        </Typography>
                      </Box>
                      <Box component="ol" sx={{ p: 0, m: 0 }}>
                        {ranking.entries.map((entry) => (
                          <Box
                            component="li"
                            key={entry.submissionId}
                            sx={{
                              listStyle: 'none',
                              p: 1.5,
                              borderTop: '1px solid',
                              borderColor: 'divider',
                              bgcolor: entry.rank === 1 ? 'var(--result-gold-wash)' : undefined,
                            }}
                          >
                            <Box
                              sx={{
                                display: 'grid',
                                gridTemplateColumns: 'auto minmax(0, 1fr) auto',
                                alignItems: 'start',
                                gap: 1,
                              }}
                            >
                              <RankBadge rank={entry.rank} />
                              <Box sx={{ minWidth: 0 }}>
                                <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', alignItems: 'center' }}>
                                  <Typography sx={{ fontWeight: 800 }}>{entry.djName}</Typography>
                                  {entry.rankGrade && (
                                    <Box
                                      component="span"
                                      sx={{
                                        ...pill,
                                        border: '1px solid',
                                        ...(entry.rankGrade === 'AAA'
                                          ? tone(1)
                                          : entry.rankGrade === 'AA'
                                            ? { color: 'primary.main', bgcolor: 'var(--accent-soft)' }
                                            : entry.rankGrade === 'A'
                                              ? { color: 'success.main', bgcolor: 'var(--success-bg)' }
                                              : tone(4)),
                                      }}
                                    >
                                      {entry.rankGrade}
                                    </Box>
                                  )}
                                </Box>
                                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                  {[entry.playEnv, entry.playOption].filter(Boolean).join(' · ')}
                                </Typography>
                              </Box>
                              <Box sx={{ textAlign: 'right', ...numeric }}>
                                <Typography variant="caption" sx={{ fontSize: 9, color: 'text.secondary' }}>
                                  {t(ranking.song.ruleType === 'ex_score' ? 'sa_ui.ex_score' : 'sa_ui.miss_count')}
                                </Typography>
                                <Typography sx={{ fontSize: 23, fontWeight: 800, lineHeight: 1.1 }}>
                                  {ranking.song.ruleType === 'ex_score'
                                    ? entry.exScore.toLocaleString()
                                    : (entry.missCount ?? '—')}
                                </Typography>
                                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                  {entry.rank === 1
                                    ? t('sa_ui.result_leader')
                                    : t('sa_ui.diff_above', { diff: signed(entry.diffFromAbove) })}
                                </Typography>
                              </Box>
                            </Box>
                            <Box
                              sx={{
                                display: 'flex',
                                flexWrap: 'wrap',
                                justifyContent: 'space-between',
                                gap: 0.75,
                                bgcolor: 'var(--surface-2)',
                                borderRadius: '8px',
                                px: 1,
                                py: 0.5,
                                mt: 1,
                                ...numeric,
                              }}
                            >
                              {(ranking.song.ruleType === 'ex_score'
                                ? [
                                    t('sa_ui.result_max', { value: signed(entry.maxDiff) }),
                                    t('sa_ui.result_aaa', { value: signed(entry.aaaDiff) }),
                                    t('sa_ui.result_bp', { value: entry.missCount ?? '—' }),
                                  ]
                                : [
                                    t('sa_ui.result_ex', { value: entry.exScore }),
                                    t('sa_ui.result_max', { value: signed(entry.maxDiff) }),
                                    t('sa_ui.result_aaa', { value: signed(entry.aaaDiff) }),
                                  ]
                              ).map((metric) => (
                                <Typography key={metric} variant="caption" sx={{ fontSize: 11 }}>
                                  {metric}
                                </Typography>
                              ))}
                            </Box>
                          </Box>
                        ))}
                      </Box>
                    </Paper>
                  )}
                </Stack>
              )
            )}
          </Box>
        </>
      )}
    </Stack>
  );
}
