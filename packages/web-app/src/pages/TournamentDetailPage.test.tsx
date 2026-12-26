import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TournamentDetailChart, TournamentDetailItem } from '@iidx/db';
import QRCode from 'qrcode';

import { TournamentDetailPage, type TournamentDetailReturnSignal } from './TournamentDetailPage';
import { sha256Hex } from '@iidx/shared';
import { ScoreDraftStore, type SavedScoreDraft } from '../services/score-draft';
import { ScoreAttackClientError } from '../services/score-attack-client';
import { PublicCatalogClientError } from '../services/public-catalog-client';

vi.mock('qrcode', () => ({
  default: {
    toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,mock'),
  },
}));

const serviceMocks = vi.hoisted(() => ({
  appDb: {
    getEvidenceRecord: vi.fn(),
    getEvidenceRelativePath: vi.fn(),
    markTournamentPublishing: vi.fn(),
    markTournamentPublished: vi.fn(),
    markTournamentPublishRetryable: vi.fn(),
    markEvidenceSendCompleted: vi.fn(),
    markEvidenceSendPending: vi.fn(),
    getOrCreateBrowserId: vi.fn(),
  },
  publicCatalogClient: {
    isAvailable: vi.fn(),
    registerTournament: vi.fn(),
    deletePublicTournament: vi.fn(),
  },
  opfs: {
    readFile: vi.fn(),
    writeFileAtomic: vi.fn(), fileExists: vi.fn(), deleteFile: vi.fn(),
  },
  scoreAttackClient: { isAvailable: vi.fn(), getTournament: vi.fn(), submitScore: vi.fn() },
}));

vi.mock('../services/context', () => ({
  useAppServices: () => serviceMocks,
}));

const originalCanvasGetContext = HTMLCanvasElement.prototype.getContext;
const originalCanvasToBlob = HTMLCanvasElement.prototype.toBlob;
const originalCreateObjectUrl = URL.createObjectURL;
const originalRevokeObjectUrl = URL.revokeObjectURL;
const originalImage = window.Image;
const originalNavigatorClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
const originalNavigatorShare = Object.getOwnPropertyDescriptor(window.navigator, 'share');
const originalNavigatorCanShare = Object.getOwnPropertyDescriptor(window.navigator, 'canShare');
const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');

const detail: TournamentDetailItem = {
  tournamentUuid: '11111111-1111-4111-8111-111111111111',
  sourceTournamentUuid: '22222222-2222-4222-8222-222222222222',
  defHash: 'def_hash_001',
  tournamentName: 'テスト大会',
  owner: 'owner',
  hashtag: 'SCOREATTACK',
  startDate: '2026-02-01',
  endDate: '2026-02-12',
  isImported: false,
  chartCount: 3,
  submittedCount: 2,
  sendWaitingCount: 1,
  pendingCount: 1,
  publicId: null,
  publicStatus: 'unpublished',
  lastPublishAttemptAt: null,
  lastSubmittedAt: '2026-02-10T12:00:00.000Z',
  charts: [
    {
      chartId: 100,
      title: 'Song A',
      playStyle: 'SP',
      difficulty: 'ANOTHER',
      level: '12',
      resolveIssue: null,
      submitted: false,
      updateSeq: 0,
      needsSend: false,
      fileDeleted: false,
    },
    {
      chartId: 101,
      title: 'Song B',
      playStyle: 'SP',
      difficulty: 'HYPER',
      level: '10',
      resolveIssue: null,
      submitted: true,
      updateSeq: 2,
      needsSend: true,
      fileDeleted: false,
    },
    {
      chartId: 102,
      title: 'Song C',
      playStyle: 'DP',
      difficulty: 'NORMAL',
      level: '8',
      resolveIssue: null,
      submitted: true,
      updateSeq: 1,
      needsSend: false,
      fileDeleted: false,
    },
  ],
};

function buildDetail(overrides: Partial<TournamentDetailItem> = {}): TournamentDetailItem {
  return {
    ...detail,
    ...overrides,
    charts: overrides.charts ?? detail.charts,
  };
}

function renderPage(
  overrides: Partial<TournamentDetailItem> = {},
  todayDate = '2026-02-10',
  options: {
    debugModeEnabled?: boolean;
    onOpenSubmit?: (chartId: number) => void;
    onOpenBatchRegister?: () => void;
    onOpenSettings?: () => void;
    onUpdated?: () => Promise<void> | void;
    onReportDebugError?: (errorMessage: string | null) => void;
    returnSignal?: TournamentDetailReturnSignal | null;
    onConsumeReturnSignal?: (token: string) => void;
    prefersReducedMotion?: boolean;
  } = {},
): void {
  render(
    <TournamentDetailPage
      detail={buildDetail(overrides)}
      todayDate={todayDate}
      onOpenSubmit={options.onOpenSubmit ?? (() => undefined)}
      {...(options.onOpenBatchRegister && { onOpenBatchRegister: options.onOpenBatchRegister })}
      onUpdated={options.onUpdated ?? (() => undefined)}
      onOpenSettings={options.onOpenSettings ?? (() => undefined)}
      debugModeEnabled={options.debugModeEnabled ?? false}
      debugLastError={null}
      onReportDebugError={options.onReportDebugError ?? (() => undefined)}
      returnSignal={options.returnSignal ?? null}
      {...(options.onConsumeReturnSignal ? { onConsumeReturnSignal: options.onConsumeReturnSignal } : {})}
      {...(options.prefersReducedMotion !== undefined ? { prefersReducedMotion: options.prefersReducedMotion } : {})}
    />,
  );
}

function mockWebShareAvailable(): { share: ReturnType<typeof vi.fn>; canShare: ReturnType<typeof vi.fn> } {
  const share = vi.fn().mockResolvedValue(undefined);
  const canShare = vi.fn().mockReturnValue(true);
  Object.defineProperty(window.navigator, 'share', {
    configurable: true,
    value: share,
  });
  Object.defineProperty(window.navigator, 'canShare', {
    configurable: true,
    value: canShare,
  });
  return { share, canShare };
}

function mockMatchMedia(maxWidth599Matches: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('max-width:599px') ? maxWidth599Matches : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function mockShareImageReady(): {
  fillTextMock: ReturnType<typeof vi.fn>;
  canvasSizeCalls: Array<{ width: number; height: number }>;
} {
  const gradient = {
    addColorStop: vi.fn(),
  } as unknown as CanvasGradient;
  const fillTextMock = vi.fn();
  const canvasSizeCalls: Array<{ width: number; height: number }> = [];
  const contextState: Record<string, unknown> = {
    createLinearGradient: vi.fn(() => gradient),
    measureText: vi.fn((text: string) => ({ width: text.length * 11 } as TextMetrics)),
    fillText: fillTextMock,
    drawImage: vi.fn(),
    textBaseline: 'alphabetic',
    textAlign: 'left',
    font: '',
    fillStyle: '#000000',
    imageSmoothingEnabled: true,
  };
  const context = new Proxy(
    contextState,
    {
      get(target, prop) {
        if (prop in target) {
          return target[prop as string];
        }
        return vi.fn();
      },
      set(target, prop, value) {
        target[prop as string] = value;
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;

  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    writable: true,
    value: vi.fn(function (this: HTMLCanvasElement) {
      canvasSizeCalls.push({ width: this.width, height: this.height });
      return context;
    }),
  });
  Object.defineProperty(HTMLCanvasElement.prototype, 'toBlob', {
    configurable: true,
    writable: true,
    value: (callback: BlobCallback): void => {
      callback(new Blob(['png'], { type: 'image/png' }));
    },
  });

  class MockImage {
    onload: ((this: GlobalEventHandlers, ev: Event) => unknown) | null = null;

    onerror: OnErrorEventHandler = null;

    set src(_: string) {
      queueMicrotask(() => {
        if (this.onload) {
          this.onload.call(this as unknown as GlobalEventHandlers, new Event('load'));
        }
      });
    }
  }

  Object.defineProperty(window, 'Image', {
    configurable: true,
    writable: true,
    value: MockImage,
  });

  return { fillTextMock, canvasSizeCalls };
}

describe('TournamentDetailPage', () => {
  beforeEach(() => {
    mockMatchMedia(false);
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      writable: true,
      value: vi.fn(() => null),
    });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => 'blob:mock'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
    Object.defineProperty(window.navigator, 'share', {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(window.navigator, 'canShare', {
      configurable: true,
      value: undefined,
    });

    vi.clearAllMocks();
    serviceMocks.appDb.getEvidenceRecord.mockResolvedValue({ fileDeleted: false });
    serviceMocks.appDb.getEvidenceRelativePath.mockResolvedValue('evidences/mock/1.jpg');
    serviceMocks.appDb.markTournamentPublishing.mockResolvedValue(undefined);
    serviceMocks.appDb.markTournamentPublished.mockResolvedValue(undefined);
    serviceMocks.appDb.markTournamentPublishRetryable.mockResolvedValue(undefined);
    serviceMocks.appDb.markEvidenceSendCompleted.mockResolvedValue(undefined);
    serviceMocks.appDb.markEvidenceSendPending.mockResolvedValue(undefined);
    serviceMocks.publicCatalogClient.isAvailable.mockReturnValue(false);
    serviceMocks.publicCatalogClient.registerTournament.mockResolvedValue({ status: 'created', publicId: 'public-1' });
    serviceMocks.opfs.readFile.mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      writable: true,
      value: originalCanvasGetContext,
    });
    Object.defineProperty(HTMLCanvasElement.prototype, 'toBlob', {
      configurable: true,
      writable: true,
      value: originalCanvasToBlob,
    });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: originalCreateObjectUrl,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: originalRevokeObjectUrl,
    });
    Object.defineProperty(window, 'Image', {
      configurable: true,
      writable: true,
      value: originalImage,
    });
    if (originalNavigatorClipboard) {
      Object.defineProperty(window.navigator, 'clipboard', originalNavigatorClipboard);
    }
    if (originalNavigatorShare) {
      Object.defineProperty(window.navigator, 'share', originalNavigatorShare);
    }
    if (originalNavigatorCanShare) {
      Object.defineProperty(window.navigator, 'canShare', originalNavigatorCanShare);
    }
    if (originalMatchMedia) {
      Object.defineProperty(window, 'matchMedia', originalMatchMedia);
    } else {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: undefined,
      });
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows at most one state badge per chart and hides shared status badge', () => {
    renderPage();

    const statusLabels = screen.getAllByTestId('tournament-detail-chart-status-label');
    expect(statusLabels).toHaveLength(2);
    expect(statusLabels.map((node) => node.getAttribute('data-chart-state'))).toEqual(['unregistered', 'unshared']);
    const actionAreas = document.querySelectorAll('.chartActions-detail');
    actionAreas.forEach((area) => {
      expect(within(area as HTMLElement).queryByTestId('tournament-detail-chart-status-label')).toBeNull();
    });
    expect(document.querySelectorAll('.chartLeftStatusRow')).toHaveLength(3);
    expect(document.querySelectorAll('.chartActionSlot')).toHaveLength(3);
    expect(screen.getByTestId('tournament-detail-submit-summary-text').getAttribute('data-send-pending-count')).toBe('1');
    expect(screen.getByTestId('tournament-summary-relative-detail').textContent).toBe('残り2日');
    expect(screen.getByTestId('tournament-summary-incomplete-unregistered-detail').textContent).toContain('1');
    expect(screen.getByTestId('tournament-summary-incomplete-unshared-detail').textContent).toContain('1');
    expect(serviceMocks.scoreAttackClient.submitScore).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '画像付きで共有' })).toBeNull();
  });

  it('uses one-column mobile layout and places actions in the status row', () => {
    mockMatchMedia(true);
    renderPage();

    expect(document.querySelectorAll('.chartActions-detail')).toHaveLength(0);
    expect(document.querySelectorAll('.chartLeftStatusRow-mobile')).toHaveLength(3);
    expect(document.querySelectorAll('.chartInlineActionSlot')).toHaveLength(3);
  });

  it('emphasizes register only for unregistered chart and keeps replace as secondary', () => {
    renderPage();

    const actionButtons = screen.getAllByTestId('tournament-detail-chart-submit-button') as HTMLButtonElement[];
    expect(actionButtons).toHaveLength(3);

    expect(actionButtons[0]?.textContent).toContain('画像を登録');
    expect(actionButtons[0]?.getAttribute('data-chart-action-tone')).toBe('primary');
    expect(actionButtons[0]?.className).toContain('chartSubmitButton-primary');

    expect(actionButtons[1]?.textContent).toContain('差し替え');
    expect(actionButtons[1]?.getAttribute('data-chart-action-tone')).toBe('secondary');
    expect(actionButtons[1]?.className).toContain('chartSubmitButton-secondary');

    expect(actionButtons[2]?.textContent).toContain('差し替え');
    expect(actionButtons[2]?.getAttribute('data-chart-action-tone')).toBe('secondary');
    expect(actionButtons[2]?.className).toContain('chartSubmitButton-secondary');
  });

  it('locks chart submit buttons for 200ms to prevent double taps', async () => {
    const onOpenSubmit = vi.fn();
    renderPage({}, '2026-02-10', { onOpenSubmit });

    const actionButtons = screen.getAllByTestId('tournament-detail-chart-submit-button');
    await userEvent.click(actionButtons[0] as HTMLElement);
    await userEvent.click(actionButtons[0] as HTMLElement);
    expect(onOpenSubmit).toHaveBeenCalledTimes(1);

    await new Promise((resolve) => {
      window.setTimeout(resolve, 210);
    });
    await userEvent.click(actionButtons[0] as HTMLElement);
    expect(onOpenSubmit).toHaveBeenCalledTimes(2);
  });

  it('highlights changed chart on saved return signal and consumes the signal token', async () => {
    const onConsumeReturnSignal = vi.fn();
    renderPage({}, '2026-02-10', {
      returnSignal: {
        token: 'signal-token-1',
        tournamentUuid: detail.tournamentUuid,
        returnReason: 'saved',
        changedChartId: '101',
        progressChanged: true,
      },
      onConsumeReturnSignal,
    });

    await waitFor(() => {
      expect(onConsumeReturnSignal).toHaveBeenCalledWith('signal-token-1');
    });
    await waitFor(() => {
      const row = document.querySelector('li[data-chart-id="101"]');
      expect(row?.className).toContain('detailChartListRow-highlighted');
    });
  });

  it('does not highlight chart rows when return reason is back', async () => {
    renderPage({}, '2026-02-10', {
      returnSignal: {
        token: 'signal-token-back',
        tournamentUuid: detail.tournamentUuid,
        returnReason: 'back',
        progressChanged: false,
      },
    });

    await waitFor(() => {
      expect(document.querySelector('.detailChartListRow-highlighted')).toBeNull();
    });
  });

  it('renders chart attributes as one line text and removes attribute badges', () => {
    renderPage();

    const metaLines = screen.getAllByTestId('tournament-detail-chart-meta-line');
    expect(metaLines).toHaveLength(3);
    expect(metaLines[0]?.textContent).toMatch(/SP\s*ANOTHER 12/);
    expect(metaLines[1]?.textContent).toMatch(/SP\s*HYPER 10/);
    expect(metaLines[2]?.textContent).toMatch(/DP\s*NORMAL 8/);
    expect(metaLines[0]?.textContent).not.toContain('・');
    expect(metaLines[0]?.textContent).not.toContain('Lv');
    expect(document.querySelector('.chartDifficultyTag')).toBeNull();
    expect(document.querySelector('.chartLevelTag')).toBeNull();
  });

  it('does not render tournament id or technical details in summary card', () => {
    renderPage({}, '2026-02-10', { debugModeEnabled: true });

    expect(screen.queryByText(new RegExp(detail.tournamentUuid.slice(0, 10)))).toBeNull();
    expect(screen.queryByText('詳細情報')).toBeNull();
    expect(screen.queryByText(`def_hash: ${detail.defHash}`)).toBeNull();
  });

  it('enables the footer share CTA outside active period when unshared charts exist', () => {
    renderPage({}, '2026-02-13');

    const footerShareButton = screen.getByTestId('tournament-detail-submit-open-button') as HTMLButtonElement;
    expect(footerShareButton.disabled).toBe(false);
  });

  it('shows resubmit CTA when unshared count is zero but local-saved charts exist', () => {
    renderPage({
      charts: detail.charts.map((chart) => ({
        ...chart,
        needsSend: false,
      })),
    });

    const footerShareButton = screen.getByTestId('tournament-detail-submit-open-button') as HTMLButtonElement;
    expect(footerShareButton.disabled).toBe(false);
    expect(footerShareButton.textContent).toContain('再提出');
  });

  it('hides the footer submit CTA when no local-saved charts exist', () => {
    renderPage({
      charts: detail.charts.map((chart) => ({
        ...chart,
        submitted: false,
        updateSeq: 0,
        needsSend: false,
        fileDeleted: false,
      })),
    });

    expect(screen.queryByTestId('tournament-detail-submit-open-button')).toBeNull();
  });

  it('opens submit share confirm dialog with cancel and one submit action', async () => {
    renderPage();

    const footerShareButton = screen.getByTestId('tournament-detail-submit-open-button');
    expect(footerShareButton.textContent).toContain('スコアを提出');

    await userEvent.click(screen.getByTestId('tournament-detail-submit-open-button'));
    const dialog = screen.getByTestId('tournament-detail-submit-dialog');
    expect(dialog).toBeTruthy();
    expect(screen.getByTestId('tournament-detail-submit-confirm-text').textContent).toBe('未共有のスコア画像を1件共有します。');
    const dialogScope = within(dialog);
    expect(dialogScope.getByRole('button', { name: 'キャンセル' })).toBeTruthy();
    expect(dialogScope.getByTestId('tournament-detail-submit-share-button')).toBeTruthy();
    expect(screen.queryByTestId('tournament-detail-submit-message-input')).toBeNull();
    expect(screen.queryByTestId('tournament-detail-mark-send-completed-button')).toBeNull();
  });

  it('explains the complete resubmit target and unchanged local images and status', async () => {
    renderPage({
      charts: detail.charts.map((chart) => ({
        ...chart,
        needsSend: false,
      })),
    });

    const footerShareButton = screen.getByTestId('tournament-detail-submit-open-button');
    expect(footerShareButton.textContent).toContain('再提出');

    await userEvent.click(footerShareButton);
    expect(screen.getByTestId('tournament-detail-submit-confirm-text').textContent).toBe('保存済みのスコア画像を2件すべて共有し直します。');
    expect(screen.getByTestId('tournament-detail-submit-resubmit-note').textContent).toBe('端末内の画像と共有済の状態は変わりません。');
  });

  it('keeps submission explanations in optional help and closes it without closing confirmation', async () => {
    renderPage();
    await userEvent.click(screen.getByTestId('tournament-detail-submit-open-button'));
    expect(screen.queryByText(/共有操作後は/)).toBeNull();
    expect(screen.queryByText(/共有できない場合は/)).toBeNull();
    const help = screen.getByRole('button', { name: 'スコア提出の説明' });
    await userEvent.click(help);
    const dialog = screen.getByRole('dialog', { name: 'スコア提出の説明' });
    expect(within(dialog).getByText(/投稿・受領は共有先で確認/)).toBeTruthy();
    expect(within(dialog).getByText(/画像の保存とメッセージのコピー/)).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'スコア提出の説明' })).toBeNull());
    expect(screen.getByTestId('tournament-detail-submit-share-button')).toBeTruthy();
    expect(document.activeElement).toBe(help);
    expect(serviceMocks.appDb.markEvidenceSendCompleted).not.toHaveBeenCalled();
  });

  it('marks as shared only on success and allows undo for the latest operation', async () => {
    const { share } = mockWebShareAvailable();
    renderPage();

    await userEvent.click(screen.getByTestId('tournament-detail-submit-open-button'));
    await userEvent.click(screen.getByTestId('tournament-detail-submit-share-button'));

    await waitFor(() => {
      expect(share).toHaveBeenCalledTimes(1);
      expect(serviceMocks.appDb.markEvidenceSendCompleted).toHaveBeenCalledWith(detail.tournamentUuid, [101]);
    });
    await waitFor(() => {
      expect(screen.getByTestId('tournament-detail-submit-summary-text').getAttribute('data-send-pending-count')).toBe('0');
    });

    const undoButton = await screen.findByTestId('tournament-detail-submit-undo-button');
    expect((await screen.findByRole('alert')).textContent).toContain('共有操作が完了し、アプリ内で1件を共有済にしました。');
    await userEvent.click(undoButton);

    await waitFor(() => {
      expect(serviceMocks.appDb.markEvidenceSendPending).toHaveBeenCalledWith(detail.tournamentUuid, [101]);
    });
    expect(screen.getByTestId('tournament-detail-submit-summary-text').getAttribute('data-send-pending-count')).toBe('1');
    expect(screen.getByRole('alert').textContent).toContain('共有先の画像や投稿は取り消されません');
  });

  it('does not mark as shared when fallback copy fails', async () => {
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockRejectedValue(new Error('copy failed')),
      },
    });
    renderPage();

    await userEvent.click(screen.getByTestId('tournament-detail-submit-open-button'));
    await userEvent.click(screen.getByTestId('tournament-detail-submit-share-button'));

    expect((await screen.findByRole('alert')).textContent).toContain('メッセージをコピーできませんでした');
    expect(screen.getByRole('alert').textContent).toContain('#SCOREATTACK');
    expect(serviceMocks.appDb.markEvidenceSendCompleted).not.toHaveBeenCalled();
    expect(screen.getByTestId('tournament-detail-submit-summary-text').getAttribute('data-send-pending-count')).toBe('1');
  });

  it.each(['unsupported', 'failed'] as const)('describes download and copy fallback when sharing is %s', async (mode) => {
    if (mode === 'failed') {
      mockWebShareAvailable().share.mockRejectedValue(new Error('share failed'));
    }
    renderPage();
    await userEvent.click(screen.getByTestId('tournament-detail-submit-open-button'));
    await userEvent.click(screen.getByTestId('tournament-detail-submit-share-button'));

    const notice = await screen.findByRole('alert');
    expect(notice.textContent).toContain('画像の保存を開始し、メッセージをコピーしました');
    expect(notice.textContent).toContain('アプリ内で1件を共有済にしました');
    expect(notice.textContent).toContain('提出先へ送ってください');
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('#SCOREATTACK ');
    expect(serviceMocks.appDb.markEvidenceSendCompleted).toHaveBeenCalledWith(detail.tournamentUuid, [101]);
    expect(screen.getByTestId('tournament-detail-submit-undo-button')).toBeTruthy();
  });

  it('explains undo failure while retaining diagnostic detail for debugging', async () => {
    const onReportDebugError = vi.fn();
    mockWebShareAvailable();
    serviceMocks.appDb.markEvidenceSendPending.mockRejectedValueOnce(new Error('DB internal detail'));
    renderPage({}, '2026-02-10', { onReportDebugError });
    await userEvent.click(screen.getByTestId('tournament-detail-submit-open-button'));
    await userEvent.click(screen.getByTestId('tournament-detail-submit-share-button'));
    await userEvent.click(await screen.findByTestId('tournament-detail-submit-undo-button'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('未共有に戻せませんでした。大会詳細で状態を確認してください。'));
    expect(onReportDebugError).toHaveBeenCalledWith('DB internal detail');
    expect(screen.getByTestId('tournament-detail-submit-summary-text').getAttribute('data-send-pending-count')).toBe('0');
  });

  it('keeps the unshared state on share cancellation without downloading', async () => {
    mockWebShareAvailable().share.mockRejectedValue(new DOMException('canceled', 'AbortError'));
    renderPage();
    await userEvent.click(screen.getByTestId('tournament-detail-submit-open-button'));
    await userEvent.click(screen.getByTestId('tournament-detail-submit-share-button'));

    expect((await screen.findByRole('alert')).textContent).toBe('共有をキャンセルしました。状態は変更していません。');
    expect(serviceMocks.appDb.markEvidenceSendCompleted).not.toHaveBeenCalled();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    expect(screen.queryByTestId('tournament-detail-submit-undo-button')).toBeNull();
    expect(screen.getByTestId('tournament-detail-submit-summary-text').getAttribute('data-send-pending-count')).toBe('1');
  });

  it.each(['read-error', 'missing'] as const)('explains image recovery for %s without marking shared', async (failure) => {
    if (failure === 'read-error') serviceMocks.opfs.readFile.mockRejectedValueOnce(new Error('OPFS internal detail'));
    else serviceMocks.appDb.getEvidenceRecord.mockResolvedValueOnce(null);
    renderPage();
    await userEvent.click(screen.getByTestId('tournament-detail-submit-open-button'));
    await userEvent.click(screen.getByTestId('tournament-detail-submit-share-button'));

    expect((await screen.findByRole('alert')).textContent).toContain('画像を登録し直して再度提出してください');
    expect(screen.getByRole('alert').textContent).not.toContain('OPFS');
    expect(serviceMocks.appDb.markEvidenceSendCompleted).not.toHaveBeenCalled();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
  });

  it('resubmits all saved images without offering undo', async () => {
    const { share } = mockWebShareAvailable();
    renderPage({ charts: detail.charts.map(chart => ({ ...chart, needsSend: false })) });
    await userEvent.click(screen.getByTestId('tournament-detail-submit-open-button'));
    await userEvent.click(screen.getByTestId('tournament-detail-submit-share-button'));
    expect((await screen.findByRole('alert')).textContent).toContain('アプリ内で2件を共有済にしました');
    expect(share.mock.calls[0]?.[0].files).toHaveLength(2);
    expect(serviceMocks.appDb.markEvidenceSendCompleted).toHaveBeenCalledWith(detail.tournamentUuid, [101, 102]);
    expect(screen.queryByTestId('tournament-detail-submit-undo-button')).toBeNull();
  });

  it.each(['2026-01-31', '2026-02-13'])('does not recommend unavailable image registration on %s', async (today) => {
    serviceMocks.opfs.readFile.mockRejectedValueOnce(new Error('image missing'));
    renderPage({}, today);
    expect(screen.queryByTestId('tournament-detail-chart-submit-button')).toBeNull();
    await userEvent.click(screen.getByTestId('tournament-detail-submit-open-button'));
    await userEvent.click(screen.getByTestId('tournament-detail-submit-share-button'));
    expect((await screen.findByRole('alert')).textContent).toBe('画像を読み込めませんでした。開催期間外は再登録できません。元の画像があれば提出先へ直接送ってください。');
    expect(serviceMocks.appDb.markEvidenceSendCompleted).not.toHaveBeenCalled();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
  });

  it('keeps submission unavailable while image collection is in progress', async () => {
    let finishRead!: (value: Uint8Array) => void;
    serviceMocks.opfs.readFile.mockReturnValueOnce(new Promise<Uint8Array>(resolve => { finishRead = resolve; }));
    mockWebShareAvailable();
    renderPage();
    await userEvent.click(screen.getByTestId('tournament-detail-submit-open-button'));
    await userEvent.click(screen.getByTestId('tournament-detail-submit-share-button'));
    await userEvent.click(screen.getByTestId('tournament-detail-submit-open-button'));
    expect((screen.getByTestId('tournament-detail-submit-share-button') as HTMLButtonElement).disabled).toBe(true);
    finishRead(new Uint8Array([1]));
    await screen.findByRole('alert');
    expect(serviceMocks.appDb.markEvidenceSendCompleted).toHaveBeenCalledTimes(1);
  });

  it.each(['2026-01-31', '2026-02-13'])('keeps registration hidden outside the active period on %s', (today) => {
    renderPage({}, today);
    expect(screen.queryByTestId('tournament-detail-chart-submit-button')).toBeNull();
    expect((screen.getByTestId('tournament-detail-submit-open-button') as HTMLButtonElement).disabled).toBe(false);
  });

  it('treats deleted images as unregistered and excludes them from submission', async () => {
    renderPage({ charts: detail.charts.map(chart => ({ ...chart, fileDeleted: true })) });
    expect(screen.getAllByTestId('tournament-detail-chart-status-label').map(node => node.getAttribute('data-chart-state')))
      .toEqual(['unregistered', 'unregistered', 'unregistered']);
    expect(screen.queryByTestId('tournament-detail-submit-open-button')).toBeNull();
  });

  it('retries publication from detail when local tournament is retryable', async () => {
    const onUpdated = vi.fn();
    serviceMocks.publicCatalogClient.isAvailable.mockReturnValue(true);
    serviceMocks.publicCatalogClient.registerTournament.mockResolvedValue({
      status: 'created',
      publicId: 'public-99',
      deleteToken: 'delete-token-99',
    });

    renderPage(
      {
        publicStatus: 'retryable',
        lastPublishAttemptAt: '2026-02-10T12:00:00.000Z',
      },
      '2026-02-10',
      { onUpdated },
    );

    expect(screen.getByTestId('tournament-summary-publication-detail').textContent).toBe('未公開（再試行可）');
    expect(screen.getByTestId('tournament-detail-publication-last-attempt').textContent).toContain('2026');

    await userEvent.click(screen.getByTestId('tournament-detail-publication-retry-button'));

    await waitFor(() => {
      expect(serviceMocks.appDb.markTournamentPublishing).toHaveBeenCalledWith(detail.tournamentUuid);
      expect(serviceMocks.publicCatalogClient.registerTournament).toHaveBeenCalledTimes(1);
      expect(serviceMocks.appDb.markTournamentPublished).toHaveBeenCalledWith(
        detail.tournamentUuid,
        'public-99',
        'delete-token-99',
      );
    });
    expect(onUpdated).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('tournament-detail-publication-notice').textContent).toBe('公開登録しました。');
  });

  it('keeps retryable notice when publication retry fails', async () => {
    const onReportDebugError = vi.fn();
    serviceMocks.publicCatalogClient.isAvailable.mockReturnValue(true);
    serviceMocks.publicCatalogClient.registerTournament.mockRejectedValue(new Error('network failed'));

    renderPage(
      {
        publicStatus: 'retryable',
      },
      '2026-02-10',
      { onReportDebugError },
    );

    await userEvent.click(screen.getByTestId('tournament-detail-publication-retry-button'));

    await waitFor(() => {
      expect(serviceMocks.appDb.markTournamentPublishRetryable).toHaveBeenCalledWith(detail.tournamentUuid);
    });
    expect(serviceMocks.appDb.markTournamentPublished).not.toHaveBeenCalled();
    expect(screen.getByTestId('tournament-detail-publication-notice').textContent).toBe('公開に失敗しました。しばらくしてから再試行してください。');
    expect(screen.queryByText(/network failed/)).toBeNull();
    expect(onReportDebugError).toHaveBeenCalledWith(expect.stringContaining('network failed'));
  });

  it.each([
    [new PublicCatalogClientError('api', 'rate limit', 'RATE_LIMITED', 429), '公開処理が混み合っています。しばらく時間をおいてから再試行してください。'],
    [new PublicCatalogClientError('api', 'public catalog request failed with status 500.', undefined, 500), '公開に失敗しました。しばらくしてから再試行してください。'],
  ])('shows actionable publication errors and reports raw details only to debug', async (error, message) => {
    const report = vi.fn();
    serviceMocks.publicCatalogClient.isAvailable.mockReturnValue(true);
    serviceMocks.publicCatalogClient.registerTournament.mockRejectedValue(error);
    renderPage({ publicStatus: 'retryable' }, '2026-02-10', { onReportDebugError: report });
    await userEvent.click(screen.getByTestId('tournament-detail-publication-retry-button'));
    expect((await screen.findByTestId('tournament-detail-publication-notice')).textContent).toBe(message);
    expect(report).toHaveBeenCalledWith(error.message);
    expect(screen.queryByText(error.message)).toBeNull();
  });

  it('opens settings from the chart mismatch warning', async () => {
    const open = vi.fn();
    renderPage({ charts: [{ ...detail.charts[0]!, resolveIssue: 'CHART_NOT_FOUND' }] }, '2026-02-10', { onOpenSettings: open });
    expect(screen.getByRole('alert').textContent).toContain('一部譜面を曲データで確認できません。設定で曲データを更新してください。');
    await userEvent.click(screen.getByRole('button', { name: '設定を開く' }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('isolates an unexpected share image error and offers a retry', async () => {
    mockShareImageReady();
    vi.mocked(QRCode.toDataURL).mockRejectedValueOnce(new Error('raw canvas failure'));
    const report = vi.fn();
    renderPage({}, '2026-02-10', { onReportDebugError: report });
    await userEvent.click(screen.getByTestId('tournament-detail-share-button'));
    expect(await screen.findByText('共有画像を作成できませんでした。この画面を閉じて、もう一度「大会情報を共有（QR）」を押してください。')).toBeTruthy();
    expect(screen.queryByText(/raw canvas failure/)).toBeNull();
    expect(report).toHaveBeenCalledWith('raw canvas failure');
    expect(screen.getByRole('button', { name: '画像を保存' }).hasAttribute('disabled')).toBe(true);
  });

  it.each([
    ['-', '対象譜面のレベルを曲データから確認できないため、共有画像を作成できません。設定で曲データを更新してから再試行してください。'],
    ['0', '共有画像に表示できる譜面がありません。対象譜面を確認し、設定で曲データを更新してから再試行してください。'],
  ])('explains unavailable chart levels %s with a remedy', async (level, message) => {
    mockShareImageReady();
    renderPage({ charts: [{ ...detail.charts[0]!, level }] });
    await userEvent.click(screen.getByTestId('tournament-detail-share-button'));
    expect(await screen.findByText(message)).toBeTruthy();
  });

  it.each(['unsupported', 'failed'])('guides %s sharing to the manual actions', async mode => {
    mockShareImageReady();
    const report = vi.fn();
    if (mode === 'failed') {
      mockWebShareAvailable().share.mockRejectedValueOnce(new Error('raw share failure'));
    }
    renderPage({}, '2026-02-10', { onReportDebugError: report });
    await userEvent.click(screen.getByTestId('tournament-detail-share-button'));
    await screen.findByAltText('共有画像プレビュー');
    await userEvent.click(within(screen.getByTestId('tournament-detail-share-dialog')).getByRole('button', { name: '共有' }));
    const message = mode === 'unsupported'
      ? 'この環境では直接共有できません。下の「画像を保存」「投稿文をコピー」をご利用ください。'
      : '共有できませんでした。下の「画像を保存」「投稿文をコピー」をご利用ください。';
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByText('画像を保存・テキストをコピー')).toBeTruthy();
    expect(screen.getByRole('button', { name: '画像を保存' }).hasAttribute('disabled')).toBe(false);
    expect(screen.queryByText('raw share failure')).toBeNull();
    if (mode === 'failed') expect(report).toHaveBeenCalledWith('raw share failure');
  });

  it('hides publication panel for imported tournaments', () => {
    serviceMocks.publicCatalogClient.isAvailable.mockReturnValue(true);

    renderPage({
      isImported: true,
      publicStatus: 'published',
      publicId: 'public-imported',
    });

    expect(screen.queryByTestId('tournament-detail-publication-panel')).toBeNull();
    expect(screen.queryByTestId('tournament-summary-publication-detail')).toBeNull();
  });

  it('simplifies share dialog and keeps only required controls', async () => {
    mockShareImageReady();
    renderPage();

    await userEvent.click(screen.getByTestId('tournament-detail-share-button'));
    const dialog = screen.getByTestId('tournament-detail-share-dialog');
    const dialogScope = within(dialog);

    expect(dialogScope.queryByTestId('tournament-detail-share-definition-alert')).toBeNull();
    expect(dialogScope.queryByText('生成画像（1080x1920）')).toBeNull();
    expect(dialogScope.getByRole('button', { name: '投稿文をコピー' })).toBeTruthy();
    expect(dialogScope.getAllByText('共有')).toHaveLength(1);
  });

  it('generates 4:5 share image and keeps QR readable settings', async () => {
    const { canvasSizeCalls } = mockShareImageReady();
    renderPage();

    await userEvent.click(screen.getByTestId('tournament-detail-share-button'));
    await waitFor(() => {
      expect(screen.getByAltText('共有画像プレビュー')).toBeTruthy();
    });

    expect(canvasSizeCalls.some((size) => size.width === 1200 && size.height === 1600)).toBe(true);
    expect(QRCode.toDataURL).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        width: 440,
        margin: 4,
        errorCorrectionLevel: 'H',
      }),
    );
  });

  it('renders every chart row without truncation and draws short chart codes', async () => {
    const { fillTextMock } = mockShareImageReady();
    const charts: TournamentDetailItem['charts'] = [
      {
        chartId: 201,
        title: 'Track 01',
        playStyle: 'SP',
        difficulty: 'BEGINNER',
        level: '3',
        resolveIssue: null,
        submitted: true,
        updateSeq: 1,
        needsSend: false,
        fileDeleted: false,
      },
      {
        chartId: 202,
        title: 'Track 02',
        playStyle: 'DP',
        difficulty: 'NORMAL',
        level: '5',
        resolveIssue: null,
        submitted: true,
        updateSeq: 1,
        needsSend: false,
        fileDeleted: false,
      },
      {
        chartId: 203,
        title: 'Track 03',
        playStyle: 'SP',
        difficulty: 'HYPER',
        level: '9',
        resolveIssue: null,
        submitted: true,
        updateSeq: 1,
        needsSend: false,
        fileDeleted: false,
      },
      {
        chartId: 204,
        title: 'Track 04',
        playStyle: 'DP',
        difficulty: 'LEGGENDARIA',
        level: '12',
        resolveIssue: null,
        submitted: true,
        updateSeq: 1,
        needsSend: false,
        fileDeleted: false,
      },
    ];
    renderPage({
      charts,
      chartCount: charts.length,
      submittedCount: charts.length,
      sendWaitingCount: 0,
      pendingCount: 0,
    });

    await userEvent.click(screen.getByTestId('tournament-detail-share-button'));
    await waitFor(() => {
      expect(screen.getByAltText('共有画像プレビュー')).toBeTruthy();
    });

    const drawnTexts = fillTextMock.mock.calls.map((call) => String(call[0]));
    expect(drawnTexts).toEqual(expect.arrayContaining(charts.map((chart) => chart.title)));
    expect(drawnTexts).toEqual(expect.arrayContaining(['SPB', 'DPN', 'SPH', 'DPL']));
    const shortCodeCalls = fillTextMock.mock.calls.filter((call) => ['SPB', 'DPN', 'SPH', 'DPL'].includes(String(call[0])));
    expect(shortCodeCalls).toHaveLength(4);
    const shortCodeYs = shortCodeCalls.map((call) => Number(call[2])) as [number, number, number, number];
    expect(shortCodeYs[1] - shortCodeYs[0]).toBe(160);
    expect(shortCodeYs[2] - shortCodeYs[1]).toBe(160);
    expect(shortCodeYs[3] - shortCodeYs[2]).toBe(160);
    const periodCall = fillTextMock.mock.calls.find((call) => {
      const value = String(call[0]);
      return value.includes('2026-02-01') && value.includes('2026-02-12');
    });
    const hashtagCall = fillTextMock.mock.calls.find((call) => String(call[0]).includes('#SCOREATTACK'));
    expect(periodCall).toBeTruthy();
    expect(hashtagCall).toBeTruthy();
    const periodY = Number(periodCall?.[2] ?? 0);
    const hashtagY = Number(hashtagCall?.[2] ?? 0);
    expect(hashtagY).toBeGreaterThan(periodY);
    expect(drawnTexts.some((text) => text.includes('開催者'))).toBe(false);
    expect(drawnTexts).not.toContain('対象譜面');
    expect(drawnTexts).not.toContain('読み取って取り込む');
  });

  it('centers chart rows vertically when chart count is three', async () => {
    const { fillTextMock } = mockShareImageReady();
    const charts: TournamentDetailItem['charts'] = [
      {
        chartId: 301,
        title: 'Center 01',
        playStyle: 'SP',
        difficulty: 'BEGINNER',
        level: '3',
        resolveIssue: null,
        submitted: true,
        updateSeq: 1,
        needsSend: false,
        fileDeleted: false,
      },
      {
        chartId: 302,
        title: 'Center 02',
        playStyle: 'DP',
        difficulty: 'NORMAL',
        level: '6',
        resolveIssue: null,
        submitted: true,
        updateSeq: 1,
        needsSend: false,
        fileDeleted: false,
      },
      {
        chartId: 303,
        title: 'Center 03',
        playStyle: 'SP',
        difficulty: 'HYPER',
        level: '10',
        resolveIssue: null,
        submitted: true,
        updateSeq: 1,
        needsSend: false,
        fileDeleted: false,
      },
    ];
    renderPage({
      charts,
      chartCount: charts.length,
      submittedCount: charts.length,
      sendWaitingCount: 0,
      pendingCount: 0,
    });

    await userEvent.click(screen.getByTestId('tournament-detail-share-button'));
    await waitFor(() => {
      expect(screen.getByAltText('共有画像プレビュー')).toBeTruthy();
    });

    const shortCodeCalls = fillTextMock.mock.calls.filter((call) => ['SPB', 'DPN', 'SPH'].includes(String(call[0])));
    expect(shortCodeCalls).toHaveLength(3);
    const shortCodeYs = shortCodeCalls.map((call) => Number(call[2])) as [number, number, number];
    expect(shortCodeYs).toEqual([488, 648, 808]);
  });

  it('copies post template text including hashtag and import URL', async () => {
    mockShareImageReady();
    renderPage();

    await userEvent.click(screen.getByTestId('tournament-detail-share-button'));
    const copyButton = await screen.findByRole('button', { name: '投稿文をコピー' });
    await waitFor(() => {
      expect((copyButton as HTMLButtonElement).disabled).toBe(false);
    });
    await userEvent.click(copyButton);

    await waitFor(() => {
      expect(window.navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
    });
    const copiedText = (window.navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(copiedText).toContain('スコアタ開催します！ #SCOREATTACK');
    expect(copiedText).toContain('/import/confirm?p=');
    expect(copiedText).toContain('\n');
  });
  it.each([
    ['2026-02-01', 'remote-1', true], ['2026-02-12', 'remote-1', true],
    ['2026-01-31', 'remote-1', false], ['2026-02-13', 'remote-1', false], ['2026-02-10', null, false],
  ] as const)('gates batch registration on %s for tournament %s', async (date, remoteTournamentId, visible) => {
    const open = vi.fn();
    renderPage({ remoteTournamentId }, date, { onOpenBatchRegister: open });
    const entry = screen.queryByRole('button', { name: 'まとめて登録' });
    if (!visible) {
      expect(entry).toBeNull();
      return;
    }
    await userEvent.click(entry!);
    expect(open).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: '画像を登録' })).toBeTruthy();
  });

  describe('online footer submission and independent image sharing', () => {
    const onlineCharts = detail.charts.slice(1).map(chart => ({ ...chart, notes: 1000, remoteSongId: `remote-${chart.chartId}` }));
    let files: Map<string, Uint8Array>;
    let store: ScoreDraftStore;
    const evidenceBytes = new Uint8Array([1, 2, 3]);
    const uploadBytes = new Uint8Array([82, 73, 70, 70, 11, 32]);
    const image = new Blob([uploadBytes], { type: 'image/webp' });
    const path = (chartId: number) => `evidences/${detail.tournamentUuid}/${chartId}.jpg`;
    const openOnline = (charts: TournamentDetailChart[] = onlineCharts) => renderPage({ remoteTournamentId: 'remote-1', charts });
    const response = (status = 'approved') => ({ submission: { status } });
    const savedFor = (chartId: number) => store.load(detail.tournamentUuid, chartId, 'remote-1');
    beforeEach(async () => {
      files = new Map(onlineCharts.map(chart => [path(chart.chartId), evidenceBytes]));
      serviceMocks.appDb.getEvidenceRelativePath.mockImplementation(async (_uuid: string, chartId: number) => path(chartId));
      serviceMocks.appDb.getEvidenceRecord.mockImplementation(async (_uuid: string, chartId: number) => ({
        sha256: sha256Hex(evidenceBytes), updateSeq: onlineCharts.find(chart => chart.chartId === chartId)?.updateSeq,
        fileDeleted: false, needsSend: true,
      }));
      serviceMocks.appDb.getOrCreateBrowserId.mockResolvedValue('browser-1');
      serviceMocks.opfs.fileExists.mockImplementation(async (path: string) => files.has(path));
      serviceMocks.opfs.readFile.mockImplementation(async (path: string) => {
        if (!files.has(path)) throw new Error('missing file');
        return files.get(path)!;
      });
      serviceMocks.opfs.writeFileAtomic.mockImplementation(async (path: string, bytes: Uint8Array) => { files.set(path, bytes.slice()); });
      serviceMocks.opfs.deleteFile.mockImplementation(async (path: string) => { files.delete(path); });
      serviceMocks.scoreAttackClient.isAvailable.mockReturnValue(true);
      serviceMocks.scoreAttackClient.submitScore.mockReset().mockResolvedValue(response());
      serviceMocks.scoreAttackClient.getTournament.mockReset().mockResolvedValue({ tournament: {
        songs: onlineCharts.map(chart => ({ ...chart, id: `resolved-${chart.chartId}` })),
      } });
      store = new ScoreDraftStore(serviceMocks.appDb as never, serviceMocks.opfs as never);
      for (const chart of onlineCharts) {
        const saved: SavedScoreDraft = { bytes: uploadBytes, image, draft: {
          version: 1, verificationTier: 'auto_approved', revision: `revision-${chart.chartId}`, remoteTournamentId: 'remote-1',
          evidenceSha256: sha256Hex(evidenceBytes), evidenceUpdateSeq: chart.updateSeq,
          imageSha256: sha256Hex(uploadBytes), mimeType: 'image/webp', submissionStatus: null,
          payload: { djName: 'PLAYER', playEnv: 'AC', playOption: 'RANDOM', exScore: 1800, missCount: 3,
            pgreat: 850, great: 100, bad: 1, poor: 2, isManualEdited: false, ocrStatus: 'verified',
            ocrToken: `signed-${chart.chartId}`, ocrExScore: 1800, ocrMissCount: 3 },
        } };
        await store.save(detail.tournamentUuid, chart.chartId, saved);
      }
    });

    it('keeps the existing top share control and places both independent actions in the fixed footer', async () => {
      openOnline();
      const footer = document.querySelector('.detailSubmitBarInner') as HTMLElement;
      expect(within(footer).getByRole('button', { name: '画像付きで共有' })).toBeTruthy();
      const submit = await within(footer).findByRole('button', { name: '提出する（未提出 2曲）' }) as HTMLButtonElement;
      await waitFor(() => expect(submit.disabled).toBe(false));
      expect(screen.getByTestId('tournament-detail-share-button').textContent).toBe('大会情報を共有（QR）');
      expect(document.querySelectorAll('.detailSubmitPrimaryButton')).toHaveLength(2);
      expect(document.querySelectorAll('.detailSubmitSubInfo')).toHaveLength(1);
    });

    it.each(['defaults', 'image-only'] as const)('shows concise score lines for %s drafts', async mode => {
      const saved = (await savedFor(102))!;
      const { ocrToken: _ocrToken, ...payload } = saved.draft.payload;
      await store.save(detail.tournamentUuid, 102, { ...saved, draft: { ...saved.draft,
        verificationTier: mode === 'defaults' ? 'needs_review_with_defaults' : 'needs_review_manual_input',
        payload: { ...payload, ocrStatus: 'mismatch',
          ...(mode === 'image-only' ? { exScore: null, missCount: null, ocrExScore: null, ocrMissCount: null, pgreat: null, great: null, bad: null, poor: null } : {}) },
      } });
      openOnline();
      await screen.findByText(mode === 'defaults' ? '⚠ 要検証(仮値)' : '✕ 要検証(入力待)');
      expect(screen.getAllByText('EX 1800 / MISS 3')).toHaveLength(mode === 'defaults' ? 2 : 1);
      if (mode === 'image-only') expect(screen.getByText('画像のみで提出')).toBeTruthy();
      expect(document.body.textContent).not.toContain('仮値 EX');
      expect(document.body.textContent).not.toContain('画像のみ提出（主催者が入力）');
    });

    it('submits sequentially with identical upload bytes and offers only results and close on completion', async () => {
      let finishFirst!: (value: unknown) => void;
      serviceMocks.scoreAttackClient.submitScore.mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; }))
        .mockResolvedValueOnce(response('needs_review'));
      openOnline();
      const submit = screen.getByTestId('tournament-detail-online-submit') as HTMLButtonElement;
      await waitFor(() => expect(submit.disabled).toBe(false));
      await userEvent.click(submit);
      expect(serviceMocks.scoreAttackClient.submitScore).toHaveBeenCalledTimes(1);
      expect(submit.disabled).toBe(true);
      finishFirst(response());
      const dialog = await screen.findByTestId('tournament-detail-online-complete');
      expect(within(dialog).getByText('2曲を提出しました。自動承認 1曲・確認待ち 1曲。')).toBeTruthy();
      expect(within(dialog).getAllByRole('button')).toHaveLength(1);
      expect(within(dialog).getByRole('button', { name: '閉じる' })).toBeTruthy();
      expect(within(dialog).getByRole('link', { name: '結果発表を見る' }).getAttribute('href')).toBe('/iidx_score_attack_manager/tournaments/remote-1/results');
      expect(within(dialog).queryByText(/共有|コピー/)).toBeNull();
      const calls = serviceMocks.scoreAttackClient.submitScore.mock.calls;
      expect(calls.map(call => call[2].payload.songId)).toEqual(['remote-101', 'remote-102']);
      for (const call of calls) {
        expect(call[0]).toBe('remote-1');
        expect(call[1]).toBe('browser-1');
        const read = new FileReader();
        const buffer = new Promise<ArrayBuffer>(resolve => { read.onload = () => resolve(read.result as ArrayBuffer); });
        read.readAsArrayBuffer(call[2].image);
        expect(new Uint8Array(await buffer)).toEqual(uploadBytes);
      }
      expect((await savedFor(101))!.draft.submissionStatus).toBe('approved');
      expect((await savedFor(102))!.draft.submissionStatus).toBe('needs_review');
      expect(serviceMocks.appDb.markEvidenceSendCompleted).not.toHaveBeenCalled();
      await userEvent.click(within(dialog).getByRole('button', { name: '閉じる' }));
      await waitFor(() => expect(screen.queryByTestId('tournament-detail-online-complete')).toBeNull());
      expect((screen.getByRole('button', { name: '画像付きで共有' }) as HTMLButtonElement).disabled).toBe(false);
      expect(screen.getByRole('button', { name: 'もう一度提出する' })).toBeTruthy();
      await userEvent.click(screen.getByRole('button', { name: '画像付きで共有' }));
      await waitFor(() => expect(serviceMocks.appDb.markEvidenceSendCompleted).toHaveBeenCalledWith(detail.tournamentUuid, [101]));
      expect((await savedFor(101))!.draft.submissionStatus).toBe('approved');
      expect((await savedFor(102))!.draft.submissionStatus).toBe('needs_review');
    });

    it('retains each success on partial failure and retries only the failed chart', async () => {
      serviceMocks.scoreAttackClient.submitScore.mockResolvedValueOnce(response()).mockRejectedValueOnce(new Error('network'));
      openOnline();
      const submit = screen.getByTestId('tournament-detail-online-submit') as HTMLButtonElement;
      await waitFor(() => expect(submit.disabled).toBe(false));
      await userEvent.click(submit);
      const dialog = await screen.findByTestId('tournament-detail-online-complete');
      expect((await savedFor(101))!.draft.submissionStatus).toBe('approved');
      expect((await savedFor(102))!.draft.submissionStatus).toBeNull();
      await userEvent.click(within(dialog).getByRole('button', { name: '閉じる' }));
      await waitFor(() => expect(screen.queryByTestId('tournament-detail-online-complete')).toBeNull());
      expect(screen.getByRole('alert').textContent).toContain('1曲を提出できませんでした');
      await userEvent.click(screen.getByRole('button', { name: '提出する（未提出 1曲）' }));
      await screen.findByTestId('tournament-detail-online-complete');
      expect(serviceMocks.scoreAttackClient.submitScore).toHaveBeenCalledTimes(3);
      expect(serviceMocks.scoreAttackClient.submitScore.mock.calls[2]![2].payload.songId).toBe('remote-102');
    });

    it('safely resolves missing song IDs from the remote chart mapping', async () => {
      openOnline(onlineCharts.map(chart => ({ ...chart, remoteSongId: null })));
      const submit = screen.getByTestId('tournament-detail-online-submit') as HTMLButtonElement;
      await waitFor(() => expect(submit.disabled).toBe(false));
      await userEvent.click(submit);
      await screen.findByTestId('tournament-detail-online-complete');
      expect(serviceMocks.scoreAttackClient.getTournament).toHaveBeenCalledTimes(1);
      expect(serviceMocks.scoreAttackClient.submitScore.mock.calls.map(call => call[2].payload.songId)).toEqual(['resolved-101', 'resolved-102']);
    });

    it('tracks a failed resubmission as pending while retaining other successful resubmissions', async () => {
      for (const chart of onlineCharts) {
        const saved = (await savedFor(chart.chartId))!;
        await store.save(detail.tournamentUuid, chart.chartId, { ...saved, draft: { ...saved.draft, submissionStatus: 'approved' } });
      }
      serviceMocks.scoreAttackClient.submitScore.mockResolvedValueOnce(response()).mockRejectedValueOnce(new Error('offline'));
      openOnline();
      const submit = screen.getByTestId('tournament-detail-online-submit') as HTMLButtonElement;
      await waitFor(() => expect(submit.textContent).toBe('もう一度提出する'));
      await userEvent.click(submit);
      const dialog = await screen.findByTestId('tournament-detail-online-complete');
      await userEvent.click(within(dialog).getByRole('button', { name: '閉じる' }));
      await waitFor(() => expect(screen.queryByTestId('tournament-detail-online-complete')).toBeNull());
      expect((await savedFor(102))!.draft.submissionStatus).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: '提出する（未提出 1曲）' }));
      await screen.findByTestId('tournament-detail-online-complete');
      expect(serviceMocks.scoreAttackClient.submitScore.mock.calls.map(call => call[2].payload.songId)).toEqual(['remote-101', 'remote-102', 'remote-102']);
    });

    it('reports missing drafts before submitting and preserves unsubmitted state when closed', async () => {
      files.delete(`${path(101)}.submission`);
      openOnline([onlineCharts[0]!]);
      const submit = screen.getByTestId('tournament-detail-online-submit') as HTMLButtonElement;
      await waitFor(() => expect(submit.disabled).toBe(false));
      await userEvent.click(submit);
      expect((await screen.findByRole('alert')).textContent).toContain('「Song B」の画像登録画面');
      expect(serviceMocks.scoreAttackClient.submitScore).not.toHaveBeenCalled();
      cleanup();
      serviceMocks.scoreAttackClient.submitScore.mockRejectedValue(new ScoreAttackClientError('api', 'closed', 'FORBIDDEN', 403));
      openOnline([onlineCharts[1]!]);
      await waitFor(() => expect((screen.getByTestId('tournament-detail-online-submit') as HTMLButtonElement).disabled).toBe(false));
      await userEvent.click(screen.getByTestId('tournament-detail-online-submit'));
      expect((await screen.findByRole('alert')).textContent).toContain('提出受付は終了');
      expect((await savedFor(102))!.draft.submissionStatus).toBeNull();
      expect(screen.queryByTestId('tournament-detail-online-complete')).toBeNull();
    });

    it('submits only finalized drafts after a partial batch save', async () => {
      const saved = (await savedFor(101))!;
      await store.save(detail.tournamentUuid, 101, { ...saved, draft: { ...saved.draft, batchStatus: 'saved' } });
      const staged = (await savedFor(102))!;
      await store.save(detail.tournamentUuid, 102, { ...staged, draft: { ...staged.draft,
        batchStatus: 'reading_complete', payload: { ...staged.draft.payload, djName: '' },
      } });
      openOnline();
      const submit = await screen.findByRole('button', { name: '提出する（未提出 1曲）' });
      expect(screen.getByText('下書き未保存の 1 曲は提出されません。')).toBeTruthy();
      await userEvent.click(submit);
      await screen.findByTestId('tournament-detail-online-complete');
      expect(serviceMocks.scoreAttackClient.submitScore).toHaveBeenCalledOnce();
      expect(serviceMocks.scoreAttackClient.submitScore).toHaveBeenCalledWith('remote-1', 'browser-1',
        expect.objectContaining({ payload: expect.objectContaining({ songId: 'remote-101' }) }));
      expect(await savedFor(102)).toBeNull();
      expect((await store.load(detail.tournamentUuid, 102, 'remote-1', true))?.draft.batchStatus).toBe('reading_complete');
    });

    it.each(['missing', 'staged'] as const)('submits a single-song draft and defers the chart with a %s draft', async state => {
      const saved = (await savedFor(101))!;
      expect(saved.draft.batchStatus).toBeUndefined();
      if (state === 'missing') files.delete(`${path(102)}.submission`);
      else {
        const staged = (await savedFor(102))!;
        await store.save(detail.tournamentUuid, 102, { ...staged, draft: { ...staged.draft,
          batchStatus: 'reading_complete', payload: { ...staged.draft.payload, djName: '' },
        } });
      }
      openOnline();
      const submit = await screen.findByRole('button', { name: '提出する（未提出 1曲）' });
      expect(screen.getByText('下書き未保存の 1 曲は提出されません。')).toBeTruthy();
      await userEvent.click(submit);
      await screen.findByTestId('tournament-detail-online-complete');
      expect(serviceMocks.scoreAttackClient.submitScore).toHaveBeenCalledOnce();
      expect(serviceMocks.scoreAttackClient.submitScore).toHaveBeenCalledWith('remote-1', 'browser-1',
        expect.objectContaining({ payload: expect.objectContaining({ songId: 'remote-101' }) }));
      expect((await savedFor(101))?.draft.submissionStatus).toBe('approved');
      expect(await savedFor(102)).toBeNull();
    });

    it.each(['share', 'fallback'] as const)('shares score text and results URL through %s without changing online pending state', async mode => {
      const share = mode === 'share' ? mockWebShareAvailable().share : null;
      openOnline();
      await waitFor(() => expect((screen.getByTestId('tournament-detail-online-submit') as HTMLButtonElement).disabled).toBe(false));
      await userEvent.click(screen.getByRole('button', { name: '画像付きで共有' }));
      await waitFor(() => expect(serviceMocks.appDb.markEvidenceSendCompleted).toHaveBeenCalledWith(detail.tournamentUuid, [101]));
      const text = share ? share.mock.calls[0]![0].text : (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(text).toContain('#SCOREATTACK');
      expect(text).toContain('Song B [SPH ☆10]');
      expect(text).toContain('EX SCORE: 1800 (MAX-200 / AAA+22) / BP: 3');
      expect(text).toContain(`結果ページ: ${window.location.origin}/iidx_score_attack_manager/tournaments/remote-1/results`);
      expect((await savedFor(101))!.draft.submissionStatus).toBeNull();
      expect(screen.getByRole('button', { name: '提出する（未提出 2曲）' })).toBeTruthy();
      expect(serviceMocks.scoreAttackClient.submitScore).not.toHaveBeenCalled();
      await userEvent.click(screen.getByTestId('tournament-detail-online-submit'));
      await screen.findByTestId('tournament-detail-online-complete');
      expect(serviceMocks.scoreAttackClient.submitScore).toHaveBeenCalledTimes(2);
    });

    it('asks to save a missing score draft before sharing incomplete score text', async () => {
      files.delete(`${path(101)}.submission`);
      const { share } = mockWebShareAvailable();
      openOnline();
      await waitFor(() => expect((screen.getByTestId('tournament-detail-online-submit') as HTMLButtonElement).disabled).toBe(false));
      await userEvent.click(screen.getByRole('button', { name: '画像付きで共有' }));
      expect((await screen.findByRole('alert')).textContent).toContain('「Song B」の画像登録画面');
      expect(share).not.toHaveBeenCalled();
      expect(serviceMocks.appDb.markEvidenceSendCompleted).not.toHaveBeenCalled();
    });
  });
});


describe('online top navigation', () => {
  beforeEach(() => { sessionStorage.clear(); });
  afterEach(() => { cleanup(); sessionStorage.clear(); });
  it('shows results but hides admin when both credentials are missing', () => {
    renderPage({ remoteTournamentId: 't1', adminToken: null });
    expect(screen.getByRole('link', { name: '集計結果を見る' }).getAttribute('href')).toContain('/tournaments/t1/results');
    expect(screen.queryByRole('link', { name: '主催者管理' })).toBeNull();
  });
  it('recognizes a persisted organizer token and synchronizes it without a URL fragment', () => {
    renderPage({ remoteTournamentId: 't1', adminToken: 'persisted-token' });
    const link = screen.getByRole('link', { name: '主催者管理' });
    expect(link.getAttribute('href')).toContain('/tournaments/t1/admin');
    expect(link.getAttribute('href')).not.toContain('#token');
    expect(sessionStorage.getItem('iidx:sa:admin-token:t1')).toBe('persisted-token');
  });
  it('recognizes an external-link session token without a persisted token', () => {
    sessionStorage.setItem('iidx:sa:admin-token:t1', 'secret');
    renderPage({ remoteTournamentId: 't1', adminToken: null });
    expect(screen.getByRole('link', { name: '主催者管理' }).getAttribute('href')).toContain('/tournaments/t1/admin');
  });
  it('preserves the existing session credential when a persisted token is also present', () => {
    sessionStorage.setItem('iidx:sa:admin-token:t1', 'session-token');
    renderPage({ remoteTournamentId: 't1', adminToken: 'persisted-token' });
    const link = screen.getByRole('link', { name: '主催者管理' });
    link.addEventListener('click', (event) => event.preventDefault(), { once: true });
    fireEvent.click(link);
    expect(sessionStorage.getItem('iidx:sa:admin-token:t1')).toBe('session-token');
  });
  it.each(['主催者管理', '集計結果を見る'])('restores the persisted credential on %s navigation if session storage was cleared', (name) => {
    renderPage({ remoteTournamentId: 't1', adminToken: 'persisted-token' });
    const link = screen.getByRole('link', { name });
    sessionStorage.clear();
    link.addEventListener('click', (event) => event.preventDefault(), { once: true });
    fireEvent.click(link);
    expect(sessionStorage.getItem('iidx:sa:admin-token:t1')).toBe('persisted-token');
    expect(link.getAttribute('href')).not.toContain('#token');
  });
  it('does not add navigation for offline tournaments', () => {
    renderPage();
    expect(screen.queryByRole('link', { name: '集計結果を見る' })).toBeNull();
    expect(screen.queryByRole('link', { name: '主催者管理' })).toBeNull();
  });
});
