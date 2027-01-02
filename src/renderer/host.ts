/**
 * Renderer-side host implementations.
 *
 * `createHost()` returns the Electron host injected by the preload bridge, or a
 * localStorage-backed `BrowserHost` when the UI runs in a plain browser (vite
 * dev without Electron, jsdom tests).
 */
import { assertValidDataName } from '../shared/data-name';
import type { HostAPI } from '../shared/host';
import type {
  ModulePackImportCancelResult,
  ModulePackImportConfirmResult,
  ModulePackImportPrepareResult,
  ModulePackScanResult,
  ModulePackSetConsentResult,
  ModulePackSetModulePermissionsResult,
  ModulePackSetEnabledResult,
  ModulePackUninstallResult,
  ModulePackConsentExpected,
  ModulePackDeleteDataResult,
  ModulePackNetworkFetchRequest,
  ModulePackNetworkFetchResult,
  ModulePackFilesRequest,
  ModulePackFilesResult,
  ModulePackFoldersRequest,
  ModulePackFoldersResult,
  ModulePackStorageRequest,
  ModulePackStorageResult,
  ModulePackApplyEvent,
  ModulePackUnloadEvent,
  ModulePackSecretHasResult,
  ModulePackSecretStatusResult,
  ModulePackSecretWriteResult,
} from '../shared/modulepack-loader';
import type { NetworkSettingsValues } from '../shared/network-settings';
import type { PackPermission } from '../shared/modulepack';
import type { AppMetrics, ResourcesRuntimePolicy } from '../shared/resources';
import type {
  StorageApplyOptions,
  StorageCategory,
  StorageCategoryInfo,
  StorageChangeRequest,
  StorageChangeResult,
  StorageInfo,
  StoragePreview,
} from '../shared/storage';
import { STORAGE_CATEGORIES } from '../shared/storage';

const STORAGE_PREFIX = 'layoutapp.';
const BROWSER_DATA_PATH = '(browser localStorage)';

function browserCategoryInfo(category: StorageCategory): StorageCategoryInfo {
  return {
    path: `${BROWSER_DATA_PATH}/${category}`,
    source: 'default',
    defaultPath: `${BROWSER_DATA_PATH}/${category}`,
    override: null,
  };
}

function browserStorageInfo(): StorageInfo {
  const categories = {} as Record<StorageCategory, StorageCategoryInfo>;
  for (const category of STORAGE_CATEGORIES) categories[category] = browserCategoryInfo(category);
  return {
    locationPath: `${BROWSER_DATA_PATH}/location.json`,
    base: BROWSER_DATA_PATH,
    defaultBase: BROWSER_DATA_PATH,
    baseSource: 'default',
    categories,
    warnings: ['storage locations are not configurable in a plain browser'],
    restartRequired: false,
    placementRisk: null,
  };
}

export class BrowserHost implements HostAPI {
  readonly kind = 'browser' as const;
  readonly windowLabel: string;

  constructor() {
    const label = new URLSearchParams(window.location.search).get('win');
    this.windowLabel = label !== null && label.length > 0 ? label : 'main';
  }

  async load(name: string): Promise<string | null> {
    const key = STORAGE_PREFIX + assertValidDataName(name);
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  async save(name: string, text: string): Promise<void> {
    const key = STORAGE_PREFIX + assertValidDataName(name);
    try {
      localStorage.setItem(key, text);
    } catch {
      /* Best effort: storage can be disabled or full. */
    }
  }

  async remove(name: string): Promise<void> {
    const key = STORAGE_PREFIX + assertValidDataName(name);
    try {
      localStorage.removeItem(key);
    } catch {
      /* Best effort. */
    }
  }

  async list(prefix: string): Promise<string[]> {
    const names: string[] = [];
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key !== null && key.startsWith(STORAGE_PREFIX + prefix)) {
          names.push(key.slice(STORAGE_PREFIX.length));
        }
      }
    } catch {
      /* Best effort. */
    }
    return names.sort();
  }

  async dataPath(): Promise<string> {
    return BROWSER_DATA_PATH;
  }

  async listModulePacks(): Promise<ModulePackScanResult> {
    // A plain browser has no data folder to scan.
    return { packs: [], warnings: [] };
  }

  async setModulePackEnabled(
    _packId: string,
    _enabled: boolean,
  ): Promise<ModulePackSetEnabledResult> {
    return { ok: false, reason: 'unsupported' };
  }

  async setModulePackConsent(
    _packId: string,
    _granted: boolean,
    _expected?: ModulePackConsentExpected,
  ): Promise<ModulePackSetConsentResult> {
    return { ok: false, reason: 'unsupported' };
  }

  async setModulePackModulePermissions(
    _packId: string,
    _moduleId: string,
    _permissions: readonly PackPermission[] | null,
  ): Promise<ModulePackSetModulePermissionsResult> {
    return { ok: false, reason: 'unsupported' };
  }

  async prepareModulePackImport(
    _kind: 'archive' | 'folder',
  ): Promise<ModulePackImportPrepareResult> {
    return { ok: false, reason: 'unsupported' };
  }

  async confirmModulePackImport(_token: string): Promise<ModulePackImportConfirmResult> {
    return { ok: false, reason: 'unsupported' };
  }

  async cancelModulePackImport(_token: string): Promise<ModulePackImportCancelResult> {
    return { ok: false, reason: 'unsupported' };
  }

  async uninstallModulePack(_packId: string): Promise<ModulePackUninstallResult> {
    return { ok: false, reason: 'unsupported' };
  }

  async modulePackStorage(
    _packId: string,
    _moduleId: string,
    _request: ModulePackStorageRequest,
  ): Promise<ModulePackStorageResult> {
    return { ok: false, reason: 'unsupported' };
  }

  async deleteModulePackData(_packId: string): Promise<ModulePackDeleteDataResult> {
    return { ok: false, reason: 'unsupported' };
  }

  async modulePackNetworkFetch(
    _packId: string,
    _moduleId: string,
    _request: ModulePackNetworkFetchRequest,
  ): Promise<ModulePackNetworkFetchResult> {
    return { ok: false, reason: 'unsupported', message: 'not supported in a plain browser' };
  }

  async modulePackFiles(
    _packId: string,
    _moduleId: string,
    _request: ModulePackFilesRequest,
  ): Promise<ModulePackFilesResult> {
    return { ok: false, reason: 'unsupported', message: 'not supported in a plain browser' };
  }

  async modulePackFolders(
    _packId: string,
    _moduleId: string,
    _request: ModulePackFoldersRequest,
  ): Promise<ModulePackFoldersResult> {
    return { ok: false, reason: 'unsupported', message: 'not supported in a plain browser' };
  }

  async modulePackSecretStatus(_packId: string): Promise<ModulePackSecretStatusResult> {
    return { ok: false, reason: 'unsupported' };
  }

  async modulePackSecretSet(
    _packId: string,
    _secretId: string,
    _value: string,
  ): Promise<ModulePackSecretWriteResult> {
    return { ok: false, reason: 'unsupported' };
  }

  async modulePackSecretClear(
    _packId: string,
    _secretId: string,
  ): Promise<ModulePackSecretWriteResult> {
    return { ok: false, reason: 'unsupported' };
  }

  async modulePackSecretHas(
    _packId: string,
    _moduleId: string,
    _secretId: string,
  ): Promise<ModulePackSecretHasResult> {
    return { ok: false, reason: 'unsupported', message: 'not supported in a plain browser' };
  }

  onModulePackApply(_handler: (event: ModulePackApplyEvent) => void): void {
    // Browser host has no module packs; nothing is ever applied live.
  }

  onModulePackUnload(_handler: (event: ModulePackUnloadEvent) => void): void {
    /* No main process and no running packs in a plain browser. */
  }

  async storageInfo(): Promise<StorageInfo> {
    return browserStorageInfo();
  }

  async previewStorage(_request: StorageChangeRequest): Promise<StoragePreview> {
    return {
      ok: false,
      error: 'storage locations are not configurable in a plain browser',
      warnings: [],
      changes: [],
      conflicts: [],
      restartRequired: false,
      files: 0,
      placementRisk: null,
    };
  }

  async setStorage(
    _request: StorageChangeRequest,
    _options?: StorageApplyOptions,
  ): Promise<StorageChangeResult> {
    return {
      ok: false,
      error: 'storage locations are not configurable in a plain browser',
      warnings: [],
      conflicts: [],
      files: 0,
      restartRequired: false,
      info: browserStorageInfo(),
    };
  }

  async pickFolder(_defaultPath?: string): Promise<string | null> {
    return null;
  }

  async openFolder(_path: string): Promise<void> {
    /* A plain browser cannot open local folders. */
  }

  async restart(): Promise<void> {
    /* BrowserHost cannot relaunch itself. */
  }

  async listWindows(): Promise<string[]> {
    return [];
  }

  async openWindow(label: string, _title: string): Promise<void> {
    const url = `${window.location.pathname}?win=${encodeURIComponent(label)}`;
    window.open(url, `layoutapp-${label}`, 'popup,width=1000,height=700');
  }

  async applyResources(_policy: ResourcesRuntimePolicy): Promise<void> {
    /* A browser tab has no main process to save resources in. */
  }

  async applyNetworkSettings(_settings: NetworkSettingsValues): Promise<void> {
    /* A browser tab has no main process doing module-pack network fetches. */
  }

  async appMetrics(): Promise<AppMetrics> {
    return {
      available: false,
      at: 0,
      processes: [],
      totalWorkingSetMb: 0,
      totalCpuPercent: 0,
      windowsReleased: false,
    };
  }

  onFlush(_handler: () => Promise<void> | void): void {
    /* The browser tab is never destroyed by the app. */
  }

  onNotice(_handler: (message: string) => void): void {
    /* No main process to send notices. */
  }

  async setFullscreen(on: boolean): Promise<void> {
    try {
      if (on) await document.documentElement.requestFullscreen();
      else if (document.fullscreenElement) await document.exitFullscreen();
    } catch {
      /* Unsupported environment: ignore. */
    }
  }

  async isFullscreen(): Promise<boolean> {
    return Boolean(document.fullscreenElement);
  }

  onBeforeQuit(handler: () => Promise<void> | void): void {
    window.addEventListener('beforeunload', () => {
      void handler();
    });
  }

  async quit(): Promise<void> {
    /* A plain browser tab cannot close itself reliably; nothing to do. */
  }
}

export function createHost(): HostAPI {
  if (typeof window !== 'undefined' && window.layoutHost) return window.layoutHost;
  return new BrowserHost();
}
