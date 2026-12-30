import React from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import InputAdornment from '@mui/material/InputAdornment';
import Paper from '@mui/material/Paper';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import CalendarTodayIcon from '@mui/icons-material/CalendarToday';
import CloudDownloadIcon from '@mui/icons-material/CloudDownload';
import DeleteIcon from '@mui/icons-material/Delete';
import LibraryMusicIcon from '@mui/icons-material/LibraryMusic';
import SearchIcon from '@mui/icons-material/Search';
import SearchOffIcon from '@mui/icons-material/SearchOff';
import TravelExploreIcon from '@mui/icons-material/TravelExplore';
import type {
  PublicTournamentChartPreviewItem,
  PublicTournamentListItem,
} from '@iidx/shared';
import { useTranslation } from 'react-i18next';

import type { PublicCatalogClient } from '../services/public-catalog-client';
import { resolvePublicCatalogErrorI18n } from '../services/public-catalog-client';

interface ResolvedChartPreviewDetail {
  title: string;
  playStyle: 'SP' | 'DP' | null;
  difficulty: string | null;
}

type ResolveChartPreviewDetails = (
  chartIds: readonly number[],
) => Promise<ReadonlyMap<number, ResolvedChartPreviewDetail>>;

interface PublicCatalogPageProps {
  client: PublicCatalogClient;
  songMasterReady: boolean;
  importedTournamentUuids?: ReadonlySet<string>;
  localDeleteTokensByPublicId?: ReadonlyMap<string, string>;
  resolveChartPreviewDetails?: ResolveChartPreviewDetails;
  onOpenImportConfirm: (rawPayloadParam: string) => void;
}

interface BannerMessage {
  text: string;
  severity: 'success' | 'warning' | 'error';
}

type LoadPhase = 'idle' | 'loading' | 'ready' | 'error';

const SKELETON_CARD_COUNT = 3;
const CHART_PREVIEW_VISIBLE_COUNT = 4;
const CHART_PREVIEW_DIFFICULTY_SHORT_MAP: Record<string, string> = {
  BEGINNER: 'B',
  NORMAL: 'N',
  HYPER: 'H',
  ANOTHER: 'A',
  LEGGENDARIA: 'L',
};

function formatHashtag(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return '#IIDX';
  }
  return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
}

function resolveActionErrorMessage(
  t: ReturnType<typeof useTranslation>['t'],
  error: unknown,
  fallbackKey: string,
): string {
  console.warn('Public catalog action failed', error);
  const spec = resolvePublicCatalogErrorI18n(error, fallbackKey);
  return spec.params ? t(spec.key, spec.params) : t(spec.key);
}

function CatalogMetaRow(props: {
  icon: React.ReactNode;
  text: string;
}): React.JSX.Element {
  return (
    <Box
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.75,
        minWidth: 0,
        color: 'text.secondary',
      }}
    >
      <Box
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          color: 'primary.main',
        }}
      >
        {props.icon}
      </Box>
      <Typography variant="body2" sx={{ minWidth: 0 }}>
        {props.text}
      </Typography>
    </Box>
  );
}

function resolveChartPreviewStyleLabel(
  item: PublicTournamentChartPreviewItem,
): string | null {
  if (!item.playStyle) {
    return null;
  }

  const difficultyKey = String(item.difficulty ?? '').trim().toUpperCase();
  if (difficultyKey.length === 0) {
    return item.playStyle;
  }

  return `${item.playStyle}${
    CHART_PREVIEW_DIFFICULTY_SHORT_MAP[difficultyKey] ?? difficultyKey[0] ?? '?'
  }`;
}

function formatChartPreviewLabel(item: PublicTournamentChartPreviewItem): string {
  const styleLabel = resolveChartPreviewStyleLabel(item);
  return styleLabel ? `${item.title} / ${styleLabel}` : item.title;
}

async function resolveItemsWithChartPreviewDetails(
  items: PublicTournamentListItem[],
  options: {
    enabled: boolean;
    resolveChartPreviewDetails: ResolveChartPreviewDetails | undefined;
  },
): Promise<PublicTournamentListItem[]> {
  if (!options.enabled || !options.resolveChartPreviewDetails) {
    return items;
  }

  const chartIds = [
    ...new Set(
      items.flatMap((item) =>
        item.chartPreview?.map((previewItem) => previewItem.chartId) ?? [],
      ),
    ),
  ];
  if (chartIds.length === 0) {
    return items;
  }

  try {
    const detailsByChartId = await options.resolveChartPreviewDetails(chartIds);
    return items.map((item) => {
      if (!item.chartPreview) {
        return item;
      }

      const chartPreview: PublicTournamentChartPreviewItem[] =
        item.chartPreview.map((previewItem) => {
          const resolvedDetail = detailsByChartId.get(previewItem.chartId);
          return {
            ...previewItem,
            title: resolvedDetail?.title ?? previewItem.title,
            playStyle: resolvedDetail?.playStyle ?? previewItem.playStyle,
            difficulty:
              resolvedDetail?.difficulty ?? previewItem.difficulty ?? null,
          };
        });
      return {
        ...item,
        chartPreview,
      };
    });
  } catch {
    return items;
  }
}

function mergeResolvedChartPreviewDetails(
  previousItems: PublicTournamentListItem[],
  resolvedItems: PublicTournamentListItem[],
): PublicTournamentListItem[] {
  const resolvedItemsByPublicId = new Map(
    resolvedItems.map((item) => [item.publicId, item] as const),
  );
  let changed = false;
  const mergedItems = previousItems.map((item) => {
    const resolvedItem = resolvedItemsByPublicId.get(item.publicId);
    if (!resolvedItem?.chartPreview || !item.chartPreview) {
      return item;
    }

    const resolvedPreviewByChartId = new Map(
      resolvedItem.chartPreview.map((previewItem) => [
        previewItem.chartId,
        previewItem,
      ] as const),
    );
    let itemChanged = false;
    const chartPreview = item.chartPreview.map((previewItem) => {
      const resolvedPreview = resolvedPreviewByChartId.get(previewItem.chartId);
      if (!resolvedPreview) {
        return previewItem;
      }
      if (
        previewItem.title === resolvedPreview.title &&
        previewItem.playStyle === resolvedPreview.playStyle &&
        previewItem.difficulty === resolvedPreview.difficulty
      ) {
        return previewItem;
      }
      itemChanged = true;
      changed = true;
      return {
        ...previewItem,
        title: resolvedPreview.title,
        playStyle: resolvedPreview.playStyle,
        difficulty: resolvedPreview.difficulty ?? null,
      };
    });

    return itemChanged ? { ...item, chartPreview } : item;
  });

  return changed ? mergedItems : previousItems;
}

function CatalogSkeletonCard(): React.JSX.Element {
  return (
    <Paper
      data-testid="public-catalog-skeleton-card"
      elevation={0}
      sx={{
        p: { xs: 2, sm: 2.5 },
        borderRadius: 3,
        border: '1px solid',
        borderColor: 'divider',
      }}
    >
      <Stack spacing={1.5}>
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          sx={{ justifyContent: 'space-between', alignItems: { xs: 'flex-start', sm: 'center' } }}
          spacing={1}
        >
          <Skeleton variant="text" width="60%" height={34} />
          <Skeleton variant="rounded" width={108} height={28} />
        </Stack>
        <Skeleton variant="text" width="48%" />
        <Skeleton variant="text" width="56%" />
        <Skeleton variant="text" width="40%" />
        <Stack direction="row" sx={{ justifyContent: 'flex-end' }}>
          <Skeleton variant="rounded" width={128} height={40} />
        </Stack>
      </Stack>
    </Paper>
  );
}

function EmptyCatalogState(props: {
  title: string;
  description?: string | undefined;
  action?: React.ReactNode | undefined;
  searchMode: boolean;
}): React.JSX.Element {
  const Icon = props.searchMode ? SearchOffIcon : TravelExploreIcon;

  return (
    <Paper
      role="status"
      elevation={0}
      sx={{
        p: { xs: 3, sm: 4 },
        borderRadius: 3,
        border: '1px solid',
        borderColor: 'divider',
        textAlign: 'center',
      }}
    >
      <Stack spacing={1.5} sx={{ alignItems: 'center' }}>
        <Box
          sx={{
            width: 68,
            height: 68,
            borderRadius: '50%',
            display: 'grid',
            placeItems: 'center',
            color: 'primary.main',
            background:
              'linear-gradient(135deg, rgba(25, 118, 210, 0.16), rgba(25, 118, 210, 0.06))',
          }}
        >
          <Icon fontSize="large" />
        </Box>
        <Typography variant="h6" sx={{ fontWeight: 700 }}>
          {props.title}
        </Typography>
        {props.description ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {props.description}
          </Typography>
        ) : null}
        {props.action}
      </Stack>
    </Paper>
  );
}

async function loadVisiblePublicTournaments(options: {
  client: PublicCatalogClient;
  importedTournamentUuids: ReadonlySet<string> | undefined;
  query: string;
  cursor: string | null;
}): ReturnType<PublicCatalogClient['listPublicTournaments']> {
  let cursor = options.cursor;
  const requestedCursors = new Set<string | null>();

  while (!requestedCursors.has(cursor)) {
    requestedCursors.add(cursor);
    const response = await options.client.listPublicTournaments({
      query: options.query,
      cursor,
    });
    const items = response.items.filter(
      (item) => !options.importedTournamentUuids?.has(item.tournamentUuid),
    );

    if (items.length > 0 || response.nextCursor === null) {
      return {
        items,
        nextCursor: response.nextCursor,
      };
    }
    cursor = response.nextCursor;
  }

  return {
    items: [],
    nextCursor: null,
  };
}

export function PublicCatalogPage(props: PublicCatalogPageProps): React.JSX.Element {
  const { t } = useTranslation();
  const clientAvailable = props.client.isAvailable();
  const [searchText, setSearchText] = React.useState('');
  const [currentQuery, setCurrentQuery] = React.useState('');
  const [items, setItems] = React.useState<PublicTournamentListItem[]>([]);
  const [nextCursor, setNextCursor] = React.useState<string | null>(null);
  const [loadPhase, setLoadPhase] = React.useState<LoadPhase>(() =>
    clientAvailable ? 'loading' : 'idle',
  );
  const [loadErrorMessage, setLoadErrorMessage] = React.useState<string | null>(
    null,
  );
  const [bannerMessage, setBannerMessage] = React.useState<BannerMessage | null>(
    null,
  );
  const [isLoadingMore, setIsLoadingMore] = React.useState(false);
  const [importingPublicId, setImportingPublicId] = React.useState<string | null>(
    null,
  );
  const [deletingPublicId, setDeletingPublicId] = React.useState<string | null>(
    null,
  );
  const [deleteDialogItem, setDeleteDialogItem] =
    React.useState<PublicTournamentListItem | null>(null);
  const mountedRef = React.useRef(true);
  const requestTokenRef = React.useRef(0);
  const itemsRef = React.useRef<PublicTournamentListItem[]>([]);
  const chartPreviewResolverRef = React.useRef<{
    enabled: boolean;
    resolveChartPreviewDetails: ResolveChartPreviewDetails | undefined;
  }>({
    enabled: props.songMasterReady,
    resolveChartPreviewDetails: props.resolveChartPreviewDetails,
  });

  chartPreviewResolverRef.current = {
    enabled: props.songMasterReady,
    resolveChartPreviewDetails: props.resolveChartPreviewDetails,
  };
  itemsRef.current = items;

  React.useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadFirstPage = React.useCallback(
    async (query: string) => {
      if (!props.client.isAvailable()) {
        setLoadPhase('idle');
        return;
      }

      const requestToken = ++requestTokenRef.current;
      setCurrentQuery(query);
      setLoadPhase('loading');
      setLoadErrorMessage(null);
      setBannerMessage(null);
      setItems([]);
      setNextCursor(null);
      setIsLoadingMore(false);

      try {
        const response = await loadVisiblePublicTournaments({
          client: props.client,
          importedTournamentUuids: props.importedTournamentUuids,
          query,
          cursor: null,
        });
        const resolvedItems = await resolveItemsWithChartPreviewDetails(
          response.items,
          chartPreviewResolverRef.current,
        );
        if (!mountedRef.current || requestToken !== requestTokenRef.current) {
          return;
        }
        setItems(resolvedItems);
        setNextCursor(response.nextCursor);
        setLoadPhase('ready');
      } catch (error) {
        if (!mountedRef.current || requestToken !== requestTokenRef.current) {
          return;
        }
        setLoadErrorMessage(
          resolveActionErrorMessage(t, error, 'public_catalog.error.list_failed'),
        );
        setLoadPhase('error');
      }
    },
    [props.client, props.importedTournamentUuids, t],
  );

  React.useEffect(() => {
    if (!props.client.isAvailable()) {
      setLoadPhase('idle');
      setLoadErrorMessage(null);
      setBannerMessage(null);
      setItems([]);
      setNextCursor(null);
      return;
    }

    void loadFirstPage(currentQuery);
  }, [loadFirstPage, props.client]);

  React.useEffect(() => {
    if (!props.songMasterReady || !props.resolveChartPreviewDetails) {
      return;
    }

    const currentItems = itemsRef.current;
    if (
      currentItems.every((item) => !item.chartPreview || item.chartPreview.length === 0)
    ) {
      return;
    }

    let cancelled = false;
    void resolveItemsWithChartPreviewDetails(currentItems, {
      enabled: true,
      resolveChartPreviewDetails: props.resolveChartPreviewDetails,
    }).then((resolvedItems) => {
      if (cancelled || !mountedRef.current) {
        return;
      }
      setItems((previous) =>
        mergeResolvedChartPreviewDetails(previous, resolvedItems),
      );
    });

    return () => {
      cancelled = true;
    };
  }, [props.resolveChartPreviewDetails, props.songMasterReady]);

  const loadMore = React.useCallback(async () => {
    if (!props.client.isAvailable() || !nextCursor || isLoadingMore) {
      return;
    }

    const requestToken = ++requestTokenRef.current;
    setIsLoadingMore(true);
    setBannerMessage(null);

    try {
      const response = await loadVisiblePublicTournaments({
        client: props.client,
        importedTournamentUuids: props.importedTournamentUuids,
        query: currentQuery,
        cursor: nextCursor,
      });
      const resolvedItems = await resolveItemsWithChartPreviewDetails(
        response.items,
        chartPreviewResolverRef.current,
      );
      if (!mountedRef.current || requestToken !== requestTokenRef.current) {
        return;
      }
      setItems((previous) => [...previous, ...resolvedItems]);
      setNextCursor(response.nextCursor);
    } catch (error) {
      if (!mountedRef.current || requestToken !== requestTokenRef.current) {
        return;
      }
      setBannerMessage({
        text: resolveActionErrorMessage(
          t,
          error,
          'public_catalog.error.list_failed',
        ),
        severity: 'warning',
      });
    } finally {
      if (mountedRef.current && requestToken === requestTokenRef.current) {
        setIsLoadingMore(false);
      }
    }
  }, [
    currentQuery,
    isLoadingMore,
    nextCursor,
    props.client,
    props.importedTournamentUuids,
    t,
  ]);

  const handleSearchSubmit = React.useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      await loadFirstPage(searchText.trim());
    },
    [loadFirstPage, searchText],
  );

  const handleClearSearch = React.useCallback(async () => {
    setSearchText('');
    await loadFirstPage('');
  }, [loadFirstPage]);

  const handleImport = React.useCallback(
    async (publicId: string) => {
      if (importingPublicId) {
        return;
      }
      if (!props.client.isAvailable()) {
        setBannerMessage({
          text: t('public_catalog.error.unavailable'),
          severity: 'warning',
        });
        return;
      }
      if (!props.songMasterReady) {
        setBannerMessage({
          text: t('public_catalog.song_master_required'),
          severity: 'warning',
        });
        return;
      }

      setBannerMessage(null);
      setImportingPublicId(publicId);

      try {
        const response = await props.client.getPublicTournamentPayload(publicId);
        if (!mountedRef.current) {
          return;
        }
        props.onOpenImportConfirm(response.payloadParam);
      } catch (error) {
        if (!mountedRef.current) {
          return;
        }
        setBannerMessage({
          text: resolveActionErrorMessage(
            t,
            error,
            'public_catalog.error.import_failed',
          ),
          severity: 'warning',
        });
      } finally {
        if (mountedRef.current) {
          setImportingPublicId((current) =>
            current === publicId ? null : current,
          );
        }
      }
    },
    [
      importingPublicId,
      props.client,
      props.onOpenImportConfirm,
      props.songMasterReady,
      t,
    ],
  );

  const handleDeleteConfirm = React.useCallback(async () => {
    if (!deleteDialogItem || deletingPublicId) {
      return;
    }

    const deleteToken = props.localDeleteTokensByPublicId?.get(
      deleteDialogItem.publicId,
    );
    if (!deleteToken) {
      setBannerMessage({
        text: t('public_catalog.error.delete_failed'),
        severity: 'error',
      });
      setDeleteDialogItem(null);
      return;
    }

    setBannerMessage(null);
    setDeletingPublicId(deleteDialogItem.publicId);

    try {
      await props.client.deletePublicTournament(
        deleteDialogItem.publicId,
        deleteToken,
      );
      if (!mountedRef.current) {
        return;
      }
      setItems((previous) =>
        previous.filter((item) => item.publicId !== deleteDialogItem.publicId),
      );
      setBannerMessage({
        text: t('public_catalog.notice.deleted'),
        severity: 'success',
      });
      setDeleteDialogItem(null);
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setBannerMessage({
        text: resolveActionErrorMessage(
          t,
          error,
          'public_catalog.error.delete_failed',
        ),
        severity: 'error',
      });
    } finally {
      if (mountedRef.current) {
        setDeletingPublicId((current) =>
          current === deleteDialogItem.publicId ? null : current,
        );
      }
    }
  }, [
    deleteDialogItem,
    deletingPublicId,
    props.client,
    props.localDeleteTokensByPublicId,
    t,
  ]);

  const hasSearchQuery = searchText.length > 0 || currentQuery.length > 0;
  const initialLoading = clientAvailable && loadPhase === 'loading' && items.length === 0;
  const initialError =
    clientAvailable &&
    loadPhase === 'error' &&
    items.length === 0 &&
    Boolean(loadErrorMessage);
  const emptyState =
    clientAvailable &&
    loadPhase === 'ready' &&
    items.length === 0 &&
    !loadErrorMessage;

  return (
    <Box className="page" sx={{ gap: 2.5, minWidth: 0, overflowWrap: 'anywhere' }}>
      <Paper
        elevation={0}
        sx={{
          p: { xs: 2.25, sm: 3 },
          borderRadius: 4,
          border: '1px solid',
          borderColor: 'divider',
          backgroundColor: 'background.paper',
          backgroundImage:
            'linear-gradient(135deg, rgba(25, 118, 210, 0.12), rgba(25, 118, 210, 0.04))',
        }}
      >
        <Stack spacing={2}>
          <Stack spacing={1}>
            <Typography variant="h5" sx={{ fontWeight: 800 }}>
              {t('public_catalog.search_title')}
            </Typography>
          </Stack>

          {!props.songMasterReady ? (
            <Alert severity="info">{t('public_catalog.song_master_required')}</Alert>
          ) : null}

          <Box component="form" onSubmit={handleSearchSubmit}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25}>
              <TextField
                fullWidth
                value={searchText}
                disabled={!clientAvailable || loadPhase === 'loading'}
                placeholder={t('public_catalog.search_placeholder')}
                onChange={(event) => setSearchText(event.target.value)}
                slotProps={{
                  htmlInput: { 'aria-label': t('public_catalog.search_placeholder') },
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <SearchIcon color="action" />
                      </InputAdornment>
                    ),
                    sx: {
                      borderRadius: 999,
                      backgroundColor: 'background.paper',
                    },
                  },
                }}
              />
              <Stack direction="row" spacing={1} sx={{ flexShrink: 0 }}>
                <Button
                  type="submit"
                  variant="contained"
                  disableElevation
                  disabled={!clientAvailable || loadPhase === 'loading'}
                  startIcon={
                    loadPhase === 'loading' ? (
                      <CircularProgress color="inherit" size={18} />
                    ) : (
                      <SearchIcon />
                    )
                  }
                  sx={{ minWidth: 120 }}
                >
                  {t('public_catalog.action.search')}
                </Button>
                {hasSearchQuery ? (
                  <Button
                    type="button"
                    variant="text"
                    onClick={() => void handleClearSearch()}
                  >
                    {t('common.clear_all')}
                  </Button>
                ) : null}
              </Stack>
            </Stack>
          </Box>
        </Stack>
      </Paper>

      {!clientAvailable ? (
        <Alert severity="warning">{t('public_catalog.error.unavailable')}</Alert>
      ) : null}

      {bannerMessage && !deleteDialogItem ? (
        <Alert severity={bannerMessage.severity}>{bannerMessage.text}</Alert>
      ) : null}

      {initialLoading ? (
        <Stack spacing={2}>
          <Typography role="status" variant="body2" sx={{ color: 'text.secondary' }}>
            {t('public_catalog.loading')}
          </Typography>
          {Array.from({ length: SKELETON_CARD_COUNT }, (_, index) => (
            <CatalogSkeletonCard key={index} />
          ))}
        </Stack>
      ) : null}

      {initialError && loadErrorMessage ? (
        <Alert
          severity="error"
          action={
            <Button
              color="inherit"
              size="small"
              onClick={() => void loadFirstPage(currentQuery)}
            >
              {t('common.reload')}
            </Button>
          }
        >
          {loadErrorMessage}
        </Alert>
      ) : null}

      {emptyState ? (
        <EmptyCatalogState
          title={
            currentQuery.length > 0
              ? t('public_catalog.empty_search')
              : t('public_catalog.empty')
          }
          searchMode={currentQuery.length > 0}
          action={
            currentQuery.length > 0 ? (
              <Button variant="outlined" onClick={() => void handleClearSearch()}>
                {t('common.clear_all')}
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {items.length > 0 ? (
        <>
          <Box
            sx={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 1,
              flexWrap: 'wrap',
            }}
          >
            <Typography role="status" variant="body2" sx={{ color: 'text.secondary' }}>
              {t('public_catalog.result_count', { count: items.length })}
            </Typography>
          </Box>

          <Stack spacing={2}>
            {items.map((item) => {
              const isImporting = importingPublicId === item.publicId;
              const isDeleting = deletingPublicId === item.publicId;
              const deleteToken = props.localDeleteTokensByPublicId?.get(
                item.publicId,
              );
              const chartCountText =
                typeof item.spChartCount === 'number' &&
                typeof item.dpChartCount === 'number'
                  ? t('public_catalog.card.chart_count_with_styles', {
                      count: item.chartCount,
                      spCount: item.spChartCount,
                      dpCount: item.dpChartCount,
                    })
                  : t('public_catalog.card.chart_count', {
                      count: item.chartCount,
                    });
              const visibleChartPreview =
                item.chartPreview?.slice(0, CHART_PREVIEW_VISIBLE_COUNT) ?? [];
              const hiddenChartPreviewCount = Math.max(
                0,
                (item.chartPreview?.length ?? 0) - visibleChartPreview.length,
              );
              return (
                <Paper
                  component="article"
                  aria-label={item.name}
                  key={item.publicId}
                  elevation={0}
                  sx={{
                    p: { xs: 2, sm: 2.5 },
                    minWidth: 0,
                    borderRadius: 3,
                    border: '1px solid',
                    borderColor: 'divider',
                    backgroundColor: 'background.paper',
                    backgroundImage:
                      'linear-gradient(180deg, rgba(25, 118, 210, 0.06), rgba(25, 118, 210, 0.015))',
                    boxShadow: '0 14px 36px rgba(15, 23, 42, 0.08)',
                  }}
                >
                  <Stack spacing={2}>
                    <Stack spacing={1.25}>
                      <Stack
                        direction={{ xs: 'column', sm: 'row' }}
                        sx={{ justifyContent: 'space-between', alignItems: { xs: 'flex-start', sm: 'center' } }}
                        spacing={1}
                      >
                        <Typography variant="h6" sx={{ fontWeight: 800, minWidth: 0 }}>
                          {item.name}
                        </Typography>
                        <Chip
                          label={formatHashtag(item.hashtag)}
                          color="primary"
                          variant="outlined"
                          sx={{ fontWeight: 700 }}
                        />
                      </Stack>

                      <Stack
                        direction={{ xs: 'column', sm: 'row' }}
                        spacing={1.25}
                        useFlexGap
                        sx={{ flexWrap: 'wrap' }}
                      >
                        <CatalogMetaRow
                          icon={<CalendarTodayIcon fontSize="small" />}
                          text={t('public_catalog.card.period', {
                            start: item.start,
                            end: item.end,
                          })}
                        />
                        <CatalogMetaRow
                          icon={<LibraryMusicIcon fontSize="small" />}
                          text={chartCountText}
                        />
                      </Stack>

                      {visibleChartPreview.length > 0 ? (
                        <Stack spacing={0.75}>
                          <Typography
                            variant="caption"
                            sx={{ color: 'text.secondary', fontWeight: 700 }}
                          >
                            {t('public_catalog.card.chart_preview_label')}
                          </Typography>
                          <Stack
                            direction="row"
                            spacing={0.75}
                            useFlexGap
                            sx={{ flexWrap: 'wrap' }}
                          >
                            {visibleChartPreview.map((previewItem) => (
                              <Chip
                                key={previewItem.chartId}
                                label={formatChartPreviewLabel(previewItem)}
                                size="small"
                                variant="outlined"
                                sx={{
                                  maxWidth: '100%',
                                  height: 'auto',
                                  '& .MuiChip-label': {
                                    whiteSpace: 'normal',
                                    overflowWrap: 'anywhere',
                                  },
                                }}
                              />
                            ))}
                            {hiddenChartPreviewCount > 0 ? (
                              <Chip
                                label={t('public_catalog.card.chart_preview_more', {
                                  count: hiddenChartPreviewCount,
                                })}
                                size="small"
                                variant="filled"
                              />
                            ) : null}
                          </Stack>
                        </Stack>
                      ) : null}
                    </Stack>

                    <Box
                      sx={{
                        display: 'flex',
                        justifyContent: 'flex-end',
                        gap: 1,
                        flexWrap: 'wrap',
                      }}
                    >
                      {deleteToken ? (
                        <Button
                          type="button"
                          variant="outlined"
                          color="error"
                          data-testid={`public-catalog-delete-button-${item.publicId}`}
                          disabled={
                            importingPublicId !== null ||
                            deletingPublicId !== null
                          }
                          startIcon={
                            isDeleting ? (
                              <CircularProgress color="inherit" size={18} />
                            ) : (
                              <DeleteIcon />
                            )
                          }
                          onClick={() => {
                            setBannerMessage(null);
                            setDeleteDialogItem(item);
                          }}
                        >
                          {isDeleting
                            ? t('common.loading')
                            : t('public_catalog.action.delete')}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="contained"
                        disableElevation
                        data-testid={`public-catalog-import-button-${item.publicId}`}
                        disabled={
                          importingPublicId !== null ||
                          deletingPublicId !== null ||
                          !props.songMasterReady
                        }
                        startIcon={
                          isImporting ? (
                            <CircularProgress color="inherit" size={18} />
                          ) : (
                            <CloudDownloadIcon />
                          )
                        }
                        onClick={() => void handleImport(item.publicId)}
                      >
                        {isImporting
                          ? t('common.loading')
                          : t('public_catalog.action.import')}
                      </Button>
                    </Box>
                  </Stack>
                </Paper>
              );
            })}
          </Stack>

          {nextCursor ? (
            <Box sx={{ display: 'flex', justifyContent: 'center' }}>
              <Button
                type="button"
                variant="outlined"
                disabled={isLoadingMore}
                startIcon={
                  isLoadingMore ? (
                    <CircularProgress color="inherit" size={18} />
                  ) : undefined
                }
                onClick={() => void loadMore()}
              >
                {isLoadingMore
                  ? t('public_catalog.loading_more')
                  : t('public_catalog.load_more')}
              </Button>
            </Box>
          ) : null}
        </>
      ) : null}

      <Dialog
        open={deleteDialogItem !== null}
        aria-describedby="public-catalog-delete-description"
        onClose={() => {
          if (!deletingPublicId) {
            setDeleteDialogItem(null);
          }
        }}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>{t('public_catalog.delete_dialog.title')}</DialogTitle>
        <DialogContent>
          <Typography id="public-catalog-delete-description" variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {t('public_catalog.delete_dialog.description', {
              name: deleteDialogItem?.name ?? '',
            })}
          </Typography>
          {bannerMessage && deleteDialogItem ? (
            <Alert severity={bannerMessage.severity} sx={{ mt: 2 }}>
              {bannerMessage.text}
            </Alert>
          ) : null}
        </DialogContent>
        <DialogActions>
          <Button
            autoFocus
            onClick={() => setDeleteDialogItem(null)}
            disabled={deletingPublicId !== null}
          >
            {t('common.cancel')}
          </Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => void handleDeleteConfirm()}
            disabled={deletingPublicId !== null}
            startIcon={
              deletingPublicId ? (
                <CircularProgress color="inherit" size={18} />
              ) : undefined
            }
          >
            {t('public_catalog.action.delete')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
