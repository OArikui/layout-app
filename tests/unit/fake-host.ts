import type { HostAPI } from '../../src/shared/host';
import type { ModulePackUnloadEvent } from '../../src/shared/modulepack-loader';
import { STORAGE_CATEGORIES } from '../../src/shared/storage';
import type { StorageCategory, StorageCategoryInfo, StorageInfo } from '../../src/shared/storage';

function fakeStorageInfo(): StorageInfo {
  const categories = {} as Record<StorageCategory, StorageCategoryInfo>;
  for (const category of STORAGE_CATEGORIES) {
    categories[category] = {
      path: `/fake/${category}`,
      source: 'default',
      defaultPath: `/fake/${category}`,
      override: null,
    };
  }
  return {
    locationPath: '/fake/location.json',
    base: '/fake',
    defaultBase: '/fake',
    baseSource: 'default',
    categories,
    warnings: [],
    restartRequired: false,
    placementRisk: null,
  };
}

/** A no-op HostAPI for renderer unit tests; override only what the test needs. */
export function createFakeHost(overrides: Partial<HostAPI> = {}): HostAPI {
  const base: HostAPI = {
    kind: 'browser',
    windowLabel: 'main',
    load: async () => null,
    save: async () => undefined,
    remove: async () => undefined,
    list: async () => [],
    dataPath: async () => '(fake)',
    listModulePacks: async () => ({ packs: [], warnings: [] }),
    setModulePackEnabled: async () => ({ ok: true }),
    setModulePackConsent: async () => ({ ok: true }),
    setModulePackModulePermissions: async () => ({ ok: true }),
    prepareModulePackImport: async () => ({ ok: false, reason: 'unsupported' }),
    confirmModulePackImport: async () => ({ ok: false, reason: 'unsupported' }),
    cancelModulePackImport: async () => ({ ok: false, reason: 'unsupported' }),
    uninstallModulePack: async () => ({ ok: false, reason: 'unsupported' }),
    modulePackStorage: async () => ({ ok: false, reason: 'unsupported' }),
    deleteModulePackData: async () => ({ ok: false, reason: 'unsupported' }),
    modulePackNetworkFetch: async () => ({
      ok: false,
      reason: 'unsupported',
      message: 'fake host',
    }),
    modulePackFiles: async () => ({
      ok: false,
      reason: 'unsupported',
      message: 'fake host',
    }),
    modulePackFolders: async () => ({
      ok: false,
      reason: 'unsupported',
      message: 'fake host',
    }),
    modulePackSecretStatus: async () => ({ ok: false, reason: 'unsupported' }),
    modulePackSecretSet: async () => ({ ok: false, reason: 'unsupported' }),
    modulePackSecretClear: async () => ({ ok: false, reason: 'unsupported' }),
    modulePackSecretHas: async () => ({
      ok: false,
      reason: 'unsupported',
      message: 'fake host',
    }),
    onModulePackUnload: () => undefined,
    onModulePackApply: () => undefined,
    storageInfo: async () => fakeStorageInfo(),
    previewStorage: async () => ({
      ok: true,
      error: null,
      warnings: [],
      changes: [],
      conflicts: [],
      restartRequired: false,
      files: 0,
      placementRisk: null,
    }),
    setStorage: async () => ({
      ok: true,
      error: null,
      warnings: [],
      conflicts: [],
      files: 0,
      restartRequired: false,
      info: fakeStorageInfo(),
    }),
    pickFolder: async () => null,
    openFolder: async () => undefined,
    restart: async () => undefined,
    listWindows: async () => [],
    openWindow: async () => undefined,
    applyResources: async () => undefined,
    applyNetworkSettings: async () => undefined,
    appMetrics: async () => ({
      available: false,
      at: 0,
      processes: [],
      totalWorkingSetMb: 0,
      totalCpuPercent: 0,
      windowsReleased: false,
    }),
    setFullscreen: async () => undefined,
    isFullscreen: async () => false,
    onBeforeQuit: () => undefined,
    onFlush: () => undefined,
    onNotice: () => undefined,
    quit: async () => undefined,
  };
  return { ...base, ...overrides };
}

/** Captures onModulePackUnload handlers so tests can emit live-unload events. */
export function createFakeModulePackUnload(): {
  onModulePackUnload: HostAPI['onModulePackUnload'];
  emit: (event: ModulePackUnloadEvent) => void;
  handlerCount: () => number;
} {
  const handlers: Array<(event: ModulePackUnloadEvent) => void> = [];
  return {
    onModulePackUnload: (handler) => {
      handlers.push(handler);
    },
    emit: (event) => {
      for (const handler of handlers) handler(event);
    },
    handlerCount: () => handlers.length,
  };
}
