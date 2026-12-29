import React from 'react';
import ReactDOM from 'react-dom/client';
import { acquireSingleTabLock, checkRuntimeCapabilities } from '@iidx/db';
import type { TournamentPayload } from '@iidx/shared';
import { ThemeProvider } from '@mui/material/styles';
import { useTranslation } from 'react-i18next';

import { App, AppFallbackUnsupported } from './App';
import { ServiceWorkerFailureScreen, type ServiceWorkerFailureReason } from './components/ServiceWorkerFailureScreen';
import i18n, { APP_LANGUAGE_SETTING_KEY, ensureI18n, normalizeLanguage } from './i18n';
import { createAppServices } from './services/app-services';
import { AppServicesProvider } from './services/context';
import { muiTheme } from './theme/mui-theme';
import { resolveImportPayloadFromLocation, type ImportConfirmErrorCode } from './utils/import-confirm';
import {
  IMPORT_DELEGATION_BROADCAST_ACK_TIMEOUT_MS,
  IMPORT_DELEGATION_CHANNEL,
  IMPORT_DELEGATION_STORAGE_ACK_KEY,
  IMPORT_DELEGATION_STORAGE_ACK_TIMEOUT_MS,
  IMPORT_DELEGATION_STORAGE_REQUEST_KEY,
  buildImportRequestMessage,
  isImportAckMessage,
  parseImportAckStorageValue,
} from './utils/import-delegation';
import { HOME_PATH } from './utils/payload-url';
import { ContextHelp } from './components/ContextHelp';
import './styles.css';

const TUTORIAL_DONE_KEY = 'tutorial_done';
const COI_RELOAD_ATTEMPT_KEY = 'coi_reload_attempt';
const SW_CONTROLLER_TIMEOUT_MS = 9000;

interface ServiceWorkerRegisterAttempt {
  registration: ServiceWorkerRegistration | null;
  errorMessage: string | null;
}

type ServiceWorkerSetupResult =
  | { status: 'controller_ready' }
  | { status: 'failed'; reason: ServiceWorkerFailureReason; errorMessage: string | null };

type ImportDelegationState = 'sending' | 'success' | 'failed';
type ImportDelegationResult = { status: 'ack'; via: 'broadcast' | 'storage' } | { status: 'not_acknowledged' };

interface LocalConsentScreenProps {
  onStart: () => void;
}

interface ImportDelegationScreenProps {
  rawPayloadParam: string;
  payloadPreview: TournamentPayload;
}

interface InvalidImportLinkScreenProps {
  code: ImportConfirmErrorCode;
  message: string;
}

function renderWithMuiTheme(root: ReturnType<typeof ReactDOM.createRoot>, content: React.ReactNode): void {
  root.render(
    <React.StrictMode>
      <ThemeProvider theme={muiTheme}>{content}</ThemeProvider>
    </React.StrictMode>,
  );
}

function safeSetLocalStorage(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function navigateToHome(): void {
  window.location.replace(HOME_PATH);
}

function tryCloseTab(): void {
  try {
    window.close();
  } catch {
    // ignore close failures
  }
}

async function sendImportRequestViaBroadcast(
  requestMessage: ReturnType<typeof buildImportRequestMessage>,
): Promise<boolean> {
  if (typeof BroadcastChannel !== 'function') {
    return false;
  }

  return await new Promise<boolean>((resolve) => {
    const channel = new BroadcastChannel(IMPORT_DELEGATION_CHANNEL);
    let settled = false;

    const finish = (acked: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timeoutId);
      channel.removeEventListener('message', onMessage);
      channel.close();
      resolve(acked);
    };

    const onMessage = (event: MessageEvent<unknown>) => {
      if (!isImportAckMessage(event.data)) {
        return;
      }
      if (event.data.requestId !== requestMessage.requestId) {
        return;
      }
      finish(true);
    };

    channel.addEventListener('message', onMessage);

    const timeoutId = window.setTimeout(() => finish(false), IMPORT_DELEGATION_BROADCAST_ACK_TIMEOUT_MS);
    try {
      channel.postMessage(requestMessage);
    } catch {
      finish(false);
    }
  });
}

async function sendImportRequestViaStorage(
  requestMessage: ReturnType<typeof buildImportRequestMessage>,
): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    let settled = false;
    const localStorageRef = (() => {
      try {
        return window.localStorage;
      } catch {
        return null;
      }
    })();
    if (!localStorageRef) {
      resolve(false);
      return;
    }

    const finish = (acked: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timeoutId);
      window.removeEventListener('storage', onStorage);
      resolve(acked);
    };

    const onStorage = (event: StorageEvent) => {
      if (event.storageArea !== localStorageRef || event.key !== IMPORT_DELEGATION_STORAGE_ACK_KEY) {
        return;
      }
      const ack = parseImportAckStorageValue(event.newValue);
      if (!ack || ack.requestId !== requestMessage.requestId) {
        return;
      }
      finish(true);
    };

    window.addEventListener('storage', onStorage);
    const timeoutId = window.setTimeout(() => finish(false), IMPORT_DELEGATION_STORAGE_ACK_TIMEOUT_MS);

    const wrote = safeSetLocalStorage(IMPORT_DELEGATION_STORAGE_REQUEST_KEY, JSON.stringify(requestMessage));
    if (!wrote) {
      finish(false);
    }
  });
}

async function delegateImportToExistingTab(rawPayloadParam: string, senderTabId: string): Promise<ImportDelegationResult> {
  const requestMessage = buildImportRequestMessage({
    requestId: crypto.randomUUID(),
    senderTabId,
    rawPayloadParam,
  });

  const broadcastAcked = await sendImportRequestViaBroadcast(requestMessage);
  if (broadcastAcked) {
    return {
      status: 'ack',
      via: 'broadcast',
    };
  }

  const storageAcked = await sendImportRequestViaStorage(requestMessage);
  if (storageAcked) {
    return {
      status: 'ack',
      via: 'storage',
    };
  }

  return { status: 'not_acknowledged' };
}

function readLocalStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocalStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage failures (private mode / policy restrictions)
  }
}

function readSessionStorage(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSessionStorage(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // ignore storage failures (private mode / policy restrictions)
  }
}

function hasReloadAttemptedInTab(): boolean {
  return readSessionStorage(COI_RELOAD_ATTEMPT_KEY) === '1';
}

function markReloadAttemptInTab(): void {
  writeSessionStorage(COI_RELOAD_ATTEMPT_KEY, '1');
}

function createServiceWorkerRegistrationAttempt(swUrl: string): Promise<ServiceWorkerRegisterAttempt> {
  return navigator.serviceWorker
    .register(swUrl)
    .then((registration) => ({ registration, errorMessage: null }))
    .catch((error: unknown) => ({
      registration: null,
      errorMessage: error instanceof Error ? error.message : String(error),
    }));
}

async function waitForServiceWorkerController(timeoutMs: number): Promise<boolean> {
  if (!('serviceWorker' in navigator)) {
    return false;
  }
  if (navigator.serviceWorker.controller) {
    return true;
  }

  return await new Promise<boolean>((resolve) => {
    let done = false;
    let timerId: number | undefined;

    const finish = (value: boolean) => {
      if (done) {
        return;
      }
      done = true;
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      resolve(value);
    };

    const onControllerChange = () => {
      if (navigator.serviceWorker.controller) {
        finish(true);
      }
    };

    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    timerId = window.setTimeout(() => finish(false), timeoutMs);

    void navigator.serviceWorker.ready
      .then(() => {
        if (navigator.serviceWorker.controller) {
          finish(true);
        }
      })
      .catch(() => {
        // keep waiting until timeout/controllerchange
      });
  });
}

async function ensureServiceWorkerController(
  swUrl: string,
  warmupAttempt: Promise<ServiceWorkerRegisterAttempt> | null,
): Promise<ServiceWorkerSetupResult> {
  if (!('serviceWorker' in navigator)) {
    return { status: 'failed', reason: 'unsupported', errorMessage: null };
  }

  const warmupResult = warmupAttempt ? await warmupAttempt : null;
  const attemptResult =
    warmupResult && warmupResult.registration ? warmupResult : await createServiceWorkerRegistrationAttempt(swUrl);
  const { registration, errorMessage } = attemptResult;
  if (!registration) {
    return { status: 'failed', reason: 'register_error', errorMessage };
  }

  const hasController = await waitForServiceWorkerController(SW_CONTROLLER_TIMEOUT_MS);
  if (!hasController) {
    return { status: 'failed', reason: 'controller_timeout', errorMessage: null };
  }

  return { status: 'controller_ready' };
}

function LocalConsentScreen(props: LocalConsentScreenProps): React.JSX.Element {
  const { t } = useTranslation();
  const [understood, setUnderstood] = React.useState(false);

  return (
    <main className="page startupShell">
      <section className="unsupported startupCard">
        <h1>{t('common.local_consent.app_name')}</h1>
        <p>{t('common.local_consent.welcome')}</p>
        <h2>{t('common.local_consent.data_title')}</h2>
        <ul>
          <li>{t('common.local_consent.items.saved_in_browser')}</li>
          <li>{t('common.local_consent.items.no_auto_sync')}</li>
          <li>{t('common.local_consent.items.may_be_lost')}</li>
        </ul>
        <label className="startupConsentCheck">
          <input
            type="checkbox"
            checked={understood}
            onChange={(event) => setUnderstood(event.currentTarget.checked)}
          />
          <span>{t('common.local_consent.understood')}</span>
        </label>
        <div className="actions">
          <button type="button" className="primaryActionButton" disabled={!understood} onClick={props.onStart}>
            {t('common.local_consent.start')}
          </button>
        </div>
      </section>
    </main>
  );
}

function SetupLoadingScreen(): React.JSX.Element {
  const { t } = useTranslation();

  return (
    <main className="page startupShell">
      <section className="unsupported startupCard">
        <div className="startupLoading" role="status" aria-live="polite" aria-label={t('common.loading')}>
          <span className="startupLoadingSpinner" aria-hidden="true" />
        </div>
      </section>
    </main>
  );
}

function InvalidImportLinkScreen(props: InvalidImportLinkScreenProps): React.JSX.Element {
  const { t } = useTranslation();

  return (
    <main className="page startupShell">
      <section className="warningBox startupCard startupFailureCard">
        <h1>{t('common.invalid_import_link.title')}</h1>
        <p>{t(`import.error.${props.code.toLowerCase()}`)}</p>
        <p>{t('import.remedy.open_link')}</p>
        <div className="actions startupActionRow">
          <button type="button" className="primaryActionButton" onClick={navigateToHome}>
            {t('common.open_app')}
          </button>
          <ContextHelp title={t('common.technical_info')}>
            <p className="startupDiagnostics">{props.code}</p>
          </ContextHelp>
        </div>
      </section>
    </main>
  );
}

function ImportDelegationScreen(props: ImportDelegationScreenProps): React.JSX.Element {
  const { t } = useTranslation();
  const senderTabIdRef = React.useRef<string>(crypto.randomUUID());
  const [state, setState] = React.useState<ImportDelegationState>('sending');
  const [attemptCount, setAttemptCount] = React.useState(0);
  const [statusHint, setStatusHint] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    setState('sending');
    setStatusHint(null);

    void delegateImportToExistingTab(props.rawPayloadParam, senderTabIdRef.current).then((result) => {
      if (cancelled) {
        return;
      }
      if (result.status === 'ack') {
        setState('success');
        setStatusHint(
          result.via === 'broadcast'
            ? t('common.import_delegation.status.ack_broadcast')
            : t('common.import_delegation.status.ack_storage'),
        );
        window.setTimeout(() => {
          tryCloseTab();
        }, 60);
        return;
      }
      setState('failed');
    });

    return () => {
      cancelled = true;
    };
  }, [attemptCount, props.rawPayloadParam, t]);

  return (
    <main className="page startupShell">
      <section className={`${state === 'failed' ? 'warningBox' : 'unsupported'} startupCard importDelegationCard`}>
        <div role="status" aria-live="polite" aria-atomic="true">
          <h1>{t(`common.import_delegation.${state}.title`)}</h1>
          <p>{t(`common.import_delegation.${state}.description`)}</p>
        </div>
        {state === 'sending' ? (
          <div className="startupLoading" aria-hidden="true">
            <span className="startupLoadingSpinner" />
          </div>
        ) : null}
        {state === 'success' ? (
          <div className="actions startupActionRow">
            <button type="button" className="primaryActionButton" onClick={tryCloseTab}>
              {t('common.close_this_tab')}
            </button>
            <ContextHelp title={t('common.technical_info')}>
              <p className="startupDiagnostics">{statusHint}</p>
            </ContextHelp>
          </div>
        ) : null}
        {state === 'failed' ? (
          <>
            <section className="detailCard">
              <h2>{t('common.import_delegation.preview.title')}</h2>
              <p>{t('common.import_delegation.preview.tournament_name', { value: props.payloadPreview.name })}</p>
              <p>{t('common.import_delegation.preview.owner', { value: props.payloadPreview.owner || t('common.not_available') })}</p>
              <p>
                {t('common.import_delegation.preview.period', {
                  start: props.payloadPreview.start,
                  end: props.payloadPreview.end,
                })}
              </p>
              <p>{t('common.import_delegation.preview.chart_count', { count: props.payloadPreview.charts.length })}</p>
              <p className="hintText">{t('common.import_delegation.preview.hint')}</p>
            </section>
            <div className="actions startupActionRow">
              <button type="button" className="primaryActionButton" onClick={navigateToHome}>
                {t('common.import_delegation.open_home')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAttemptCount((current) => current + 1);
                }}
              >
                {t('common.import_delegation.retry')}
              </button>
            </div>
          </>
        ) : null}
      </section>
    </main>
  );
}

async function waitForLocalConsent(root: ReturnType<typeof ReactDOM.createRoot>): Promise<void> {
  if (readLocalStorage(TUTORIAL_DONE_KEY) === '1') {
    return;
  }

  await new Promise<void>((resolve) => {
    let completed = false;
    const handleStart = () => {
      if (completed) {
        return;
      }
      completed = true;
      writeLocalStorage(TUTORIAL_DONE_KEY, '1');
      resolve();
    };

    renderWithMuiTheme(root, <LocalConsentScreen onStart={handleStart} />);
  });
}

async function bootstrap(): Promise<void> {
  await ensureI18n();

  const rootElement = document.getElementById('root');
  if (!rootElement) {
    throw new Error(i18n.t('common.bootstrap.root_missing'));
  }

  const root = ReactDOM.createRoot(rootElement);
  const importPayloadResult = resolveImportPayloadFromLocation({
    pathname: window.location.pathname,
    search: window.location.search,
  });
  const swUrl = `${import.meta.env.BASE_URL}sw.js`;
  const swWarmupAttempt =
    !import.meta.env.DEV && 'serviceWorker' in navigator ? createServiceWorkerRegistrationAttempt(swUrl) : null;

  await waitForLocalConsent(root);

  renderWithMuiTheme(root, <SetupLoadingScreen />);

  if (!import.meta.env.DEV) {
    const swSetupResult = await ensureServiceWorkerController(swUrl, swWarmupAttempt);
    if (swSetupResult.status === 'failed') {
      renderWithMuiTheme(root, <ServiceWorkerFailureScreen reason={swSetupResult.reason} errorMessage={swSetupResult.errorMessage} />);
      return;
    }

    if (globalThis.crossOriginIsolated !== true) {
      if (!hasReloadAttemptedInTab()) {
        markReloadAttemptInTab();
        window.location.reload();
        await new Promise<never>(() => {
          /* stop boot sequence until reload */
        });
      }

      renderWithMuiTheme(
        root,
        <AppFallbackUnsupported
          kind="isolation"
          reasons={[
            'Cross-Origin-Isolation (COOP/COEP)',
            i18n.t('common.bootstrap.cross_origin_isolated_unavailable_after_setup'),
          ]}
        />,
      );
      return;
    }
  }

  const capability = checkRuntimeCapabilities();
  const reasons: string[] = [];
  if (!capability.webLocks) {
    reasons.push('Web Locks API');
  }
  if (!capability.opfs) {
    reasons.push('OPFS');
  }
  if (!capability.crossOriginIsolated) {
    reasons.push('Cross-Origin-Isolation (COOP/COEP)');
  }
  if (!capability.wasm) {
    reasons.push('WebAssembly');
  }
  if (!capability.serviceWorker) {
    reasons.push('Service Worker');
  }

  if (reasons.length > 0) {
    renderWithMuiTheme(root, <AppFallbackUnsupported kind="capabilities" reasons={reasons} />);
    return;
  }

  let releaseLock: (() => void) | null = null;
  try {
    releaseLock = await acquireSingleTabLock('iidx-score-attack-web-lock');
  } catch {
    if (importPayloadResult.status === 'invalid') {
      renderWithMuiTheme(root, <InvalidImportLinkScreen code={importPayloadResult.error.code} message={importPayloadResult.error.message} />);
      return;
    }
    if (importPayloadResult.status === 'ready') {
      renderWithMuiTheme(
        root,
        <ImportDelegationScreen
          rawPayloadParam={importPayloadResult.rawPayloadParam}
          payloadPreview={importPayloadResult.payload}
        />,
      );
      return;
    }
    renderWithMuiTheme(root, <AppFallbackUnsupported kind="other_tab" reasons={[i18n.t('common.bootstrap.already_running_in_other_tab')]} />);
    return;
  }

  const initializationTimeout = new Error(i18n.t('common.bootstrap.initialization_timeout'));
  try {
    const services = await Promise.race([
      createAppServices(),
      new Promise<never>((_, reject) => {
        window.setTimeout(() => reject(initializationTimeout), 20000);
      }),
    ]);
    const persistedLanguage = await services.appDb.getSetting(APP_LANGUAGE_SETTING_KEY).catch(() => null);
    await ensureI18n(normalizeLanguage(persistedLanguage));

    window.addEventListener('beforeunload', () => {
      if (releaseLock) {
        releaseLock();
        releaseLock = null;
      }
      void services.appDb.dispose();
    });

    renderWithMuiTheme(
      root,
      <AppServicesProvider services={services}>
        <App webLockAcquired />
      </AppServicesProvider>,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const reason = message.includes('no such vfs: opfs')
      ? i18n.t('common.bootstrap.opfs_vfs_init_failed')
      : i18n.t('common.bootstrap.initialization_error', { message });

    const kind = error === initializationTimeout ? 'timeout' : message.includes('no such vfs: opfs') ? 'storage' : 'unexpected';
    renderWithMuiTheme(root, <AppFallbackUnsupported kind={kind} reasons={[reason]} />);
  }
}

void bootstrap();
