/**
 * IPC handlers for `HostAPI`. Every call must come from the app's own page and
 * every argument is validated here (never trust the renderer); names are
 * validated again by data.ts before a path is built.
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent, OpenDialogOptions, WebContents } from 'electron';
import { assertValidDataName } from '../shared/data-name';
import { IPC_CHANNELS } from '../shared/ipc';
import type {
  ModulePackImportCancelResult,
  ModulePackImportConfirmResult,
  ModulePackImportPrepareResult,
  ModulePackScanResult,
  ModulePackSetConsentResult,
  ModulePackSetModulePermissionsResult,
  ModulePackSetEnabledResult,
  ModulePackConsentExpected,
  ModulePackDeleteDataResult,
  ModulePackNetworkFetchRequest,
  ModulePackNetworkFetchResult,
  ModulePackFilesRequest,
  ModulePackFilesResult,
  ModulePackFoldersRequest,
  ModulePackFoldersResult,
  ModulePackSecretHasResult,
  ModulePackSecretStatusResult,
  ModulePackSecretWriteResult,
  ModulePackStorageRequest,
  ModulePackStorageResult,
  ModulePackUninstallResult,
} from '../shared/modulepack-loader';
import {
  isValidStorageKey,
  storageValueBytes,
  validateFilesRequest,
  validateFoldersRequest,
  validateNetworkFetchRequest,
  FILES_MAX_TEXT_BYTES,
  STORAGE_MAX_VALUE_BYTES,
} from '../shared/modulepack-bridge';
import { isValidNetworkHost } from '../shared/network-host';
import { isValidSecretId, normalizeSecretGrants, PACK_PERMISSIONS } from '../shared/modulepack';
import type { PackPermission } from '../shared/modulepack';
import type { NetworkSettingsValues } from '../shared/network-settings';
import { isNetworkSettingsValues } from '../shared/network-settings';
import type { AppMetrics, ResourcesRuntimePolicy } from '../shared/resources';
import { isResourcesRuntimePolicy } from '../shared/resources';
import type { StorageApplyOptions, StorageChangeRequest } from '../shared/storage';
import { isStorageCategory } from '../shared/storage';
import type { StorageCategory } from '../shared/storage';
import { requireExtraWindowLabel } from '../shared/window-label';
import type { DataStore } from './data';
import { requireTrustedSender, runIfTrustedSender } from './sender';
import type { SenderPolicy } from './sender';
import type { StorageController } from './storage';

function requireString(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new TypeError(`${what} must be a string`);
  return value;
}

function requireBoolean(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') throw new TypeError(`${what} must be a boolean`);
  return value;
}

function requireStorageRequest(value: unknown): StorageChangeRequest {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('storage request must be an object');
  }
  const raw = value as Record<string, unknown>;
  const request: StorageChangeRequest = {};

  if ('base' in raw) {
    if (raw.base !== null && typeof raw.base !== 'string') {
      throw new TypeError('storage base must be a string or null');
    }
    request.base = raw.base;
  }

  if ('overrides' in raw) {
    if (typeof raw.overrides !== 'object' || raw.overrides === null) {
      throw new TypeError('storage overrides must be an object');
    }
    const overrides: Partial<Record<StorageCategory, string | null>> = {};
    for (const [key, item] of Object.entries(raw.overrides)) {
      if (!isStorageCategory(key)) throw new TypeError(`unknown storage category: ${key}`);
      if (item !== null && typeof item !== 'string') {
        throw new TypeError(`storage override for ${key} must be a string or null`);
      }
      overrides[key] = item;
    }
    request.overrides = overrides;
  }
  return request;
}

function requireStorageOptions(value: unknown): StorageApplyOptions {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('storage options must be an object');
  }
  const raw = value as Record<string, unknown>;
  const options: StorageApplyOptions = {};
  if ('move' in raw) {
    if (raw.move !== 'move' && raw.move !== 'copy' && raw.move !== 'none') {
      throw new TypeError('storage move must be move, copy or none');
    }
    options.move = raw.move;
  }
  if ('overwrite' in raw) options.overwrite = requireBoolean(raw.overwrite, 'overwrite');
  if ('acknowledgeRisk' in raw) {
    options.acknowledgeRisk = requireBoolean(raw.acknowledgeRisk, 'acknowledgeRisk');
  }
  return options;
}

export interface IpcDependencies {
  readonly store: DataStore;
  readonly storage: StorageController;
  readonly senderPolicy: SenderPolicy;
  readonly listWindows: () => Promise<string[]>;
  readonly openWindow: (label: string, title: string) => void;
  readonly applyResources: (policy: ResourcesRuntimePolicy) => void;
  readonly applyNetworkSettings: (settings: NetworkSettingsValues) => void;
  readonly listModulePacks: () => Promise<ModulePackScanResult>;
  readonly setModulePackEnabled: (
    packId: string,
    enabled: boolean,
  ) => Promise<ModulePackSetEnabledResult>;
  readonly setModulePackConsent: (
    packId: string,
    granted: boolean,
    expected?: ModulePackConsentExpected,
  ) => Promise<ModulePackSetConsentResult>;
  readonly setModulePackModulePermissions: (
    packId: string,
    moduleId: string,
    permissions: readonly PackPermission[] | null,
  ) => Promise<ModulePackSetModulePermissionsResult>;
  readonly prepareModulePackImport?: (sourcePath: string) => Promise<ModulePackImportPrepareResult>;
  readonly confirmModulePackImport?: (token: string) => Promise<ModulePackImportConfirmResult>;
  readonly cancelModulePackImport?: (token: string) => Promise<ModulePackImportCancelResult>;
  readonly uninstallModulePack?: (packId: string) => Promise<ModulePackUninstallResult>;
  readonly modulePackStorage?: (
    packId: string,
    moduleId: string,
    request: ModulePackStorageRequest,
  ) => Promise<ModulePackStorageResult>;
  readonly deleteModulePackData?: (packId: string) => Promise<ModulePackDeleteDataResult>;
  readonly modulePackNetworkFetch?: (
    packId: string,
    moduleId: string,
    request: ModulePackNetworkFetchRequest,
  ) => Promise<ModulePackNetworkFetchResult>;
  readonly modulePackFiles?: (
    packId: string,
    moduleId: string,
    request: ModulePackFilesRequest,
    parent: BrowserWindow | null,
  ) => Promise<ModulePackFilesResult>;
  readonly modulePackFolders?: (
    packId: string,
    moduleId: string,
    request: ModulePackFoldersRequest,
    parent: BrowserWindow | null,
  ) => Promise<ModulePackFoldersResult>;
  readonly modulePackSecretStatus?: (packId: string) => Promise<ModulePackSecretStatusResult>;
  readonly modulePackSecretSet?: (
    packId: string,
    secretId: string,
    value: string,
  ) => Promise<ModulePackSecretWriteResult>;
  readonly modulePackSecretClear?: (
    packId: string,
    secretId: string,
  ) => Promise<ModulePackSecretWriteResult>;
  readonly modulePackSecretHas?: (
    packId: string,
    moduleId: string,
    secretId: string,
  ) => Promise<ModulePackSecretHasResult>;
  /** Only true when the app was launched by the E2E harness. */
  readonly e2e?: boolean;
  readonly getAppMetrics: () => AppMetrics;
  readonly ackQuitFrom: (sender: WebContents) => void;
  readonly ackFlushFrom: (sender: WebContents, success: boolean) => void;
  readonly isDiscardingSender: (sender: WebContents) => boolean;
}

let registered = false;

export function registerIpcHandlers(deps: IpcDependencies): void {
  if (registered) return;
  registered = true;

  /** All handlers go through the same sender check before touching arguments. */
  function handle(
    channel: string,
    fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
  ): void {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      requireTrustedSender(event, deps.senderPolicy);
      return fn(event, ...args);
    });
  }

  function on(channel: string, fn: (event: IpcMainEvent, ...args: unknown[]) => void): void {
    ipcMain.on(channel, (event, ...args: unknown[]) => {
      // Never throw here: ipcMain.on has no promise to reject, and an uncaught
      // exception in main can pop up an Electron error dialog.
      runIfTrustedSender(event, deps.senderPolicy, () => fn(event, ...args));
    });
  }

  handle(IPC_CHANNELS.load, (_event, name) => deps.store.load(assertValidDataName(name)));

  handle(IPC_CHANNELS.save, (event, name, text) => {
    const validatedName = assertValidDataName(name);
    if (deps.isDiscardingSender(event.sender)) return; // its layout is being discarded
    return deps.store.save(validatedName, requireString(text, 'text'));
  });

  handle(IPC_CHANNELS.remove, (_event, name) => deps.store.remove(assertValidDataName(name)));

  handle(IPC_CHANNELS.list, (_event, prefix) => deps.store.list(requireString(prefix, 'prefix')));

  handle(IPC_CHANNELS.dataPath, async () => {
    await deps.store.ensure();
    return deps.store.dir;
  });

  handle(IPC_CHANNELS.storageInfo, () => deps.storage.getInfo());

  handle(IPC_CHANNELS.previewStorage, (_event, request) =>
    deps.storage.preview(requireStorageRequest(request)),
  );

  handle(IPC_CHANNELS.setStorage, (_event, request, options) =>
    deps.storage.setStorage(requireStorageRequest(request), requireStorageOptions(options)),
  );

  handle(IPC_CHANNELS.pickFolder, async (event, defaultPath) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory'],
    };
    if (typeof defaultPath === 'string' && defaultPath.length > 0) options.defaultPath = defaultPath;
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  handle(IPC_CHANNELS.openFolder, async (_event, path) => {
    const target = requireString(path, 'path');
    const error = await shell.openPath(target);
    if (error) throw new Error(error);
  });

  handle(IPC_CHANNELS.restart, () => {
    app.relaunch();
    app.quit();
  });

  handle(IPC_CHANNELS.listWindows, () => deps.listWindows());

  handle(IPC_CHANNELS.openWindow, (_event, label, title) => {
    deps.openWindow(requireExtraWindowLabel(label), requireString(title, 'title'));
  });

  handle(IPC_CHANNELS.applyResources, (_event, policy) => {
    if (!isResourcesRuntimePolicy(policy)) throw new TypeError('resource policy is invalid');
    deps.applyResources(policy);
  });

  handle(IPC_CHANNELS.applyNetworkSettings, (_event, settings) => {
    if (!isNetworkSettingsValues(settings)) {
      throw new TypeError('network settings are invalid');
    }
    deps.applyNetworkSettings(settings);
  });

  handle(IPC_CHANNELS.listModulePacks, (_event, ...args) => {
    if (args.length > 0) throw new TypeError('listModulePacks takes no arguments');
    return deps.listModulePacks();
  });

  handle(IPC_CHANNELS.setModulePackEnabled, (_event, packId, enabled) => {
    const id = requireString(packId, 'packId');
    const on = requireBoolean(enabled, 'enabled');
    return deps.setModulePackEnabled(id, on);
  });

  function requireConsentExpected(value: unknown): ModulePackConsentExpected {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new TypeError('consent expected must be an object');
    }
    const raw = value as Record<string, unknown>;
    if (Object.keys(raw).sort().join(',') !== 'networkHosts,permissions,secrets,version') {
      throw new TypeError('consent expected has unknown or missing fields');
    }
    const version = requireString(raw['version'], 'expected.version');
    if (version.length === 0 || version.length > 64) {
      throw new TypeError('expected.version is invalid');
    }
    if (
      !Array.isArray(raw['permissions']) ||
      raw['permissions'].length > PACK_PERMISSIONS.length ||
      !raw['permissions'].every(
        (entry) =>
          typeof entry === 'string' &&
          (PACK_PERMISSIONS as readonly string[]).includes(entry),
      ) ||
      new Set(raw['permissions']).size !== raw['permissions'].length
    ) {
      throw new TypeError('expected.permissions is invalid');
    }
    if (
      !Array.isArray(raw['networkHosts']) ||
      raw['networkHosts'].length > 8 ||
      !raw['networkHosts'].every((entry) => isValidNetworkHost(entry)) ||
      new Set(raw['networkHosts']).size !== raw['networkHosts'].length
    ) {
      throw new TypeError('expected.networkHosts is invalid');
    }
    const rawSecrets = raw['secrets'];
    const secrets =
      Array.isArray(rawSecrets) && rawSecrets.length === 0 ? [] : normalizeSecretGrants(rawSecrets);
    if (secrets === null) {
      throw new TypeError('expected.secrets is invalid');
    }
    return {
      version,
      permissions: raw['permissions'] as PackPermission[],
      networkHosts: raw['networkHosts'] as string[],
      secrets,
    };
  }

  handle(IPC_CHANNELS.setModulePackConsent, (_event, packId, granted, expected, ...extra) => {
    // `expected` is only what the dialog showed; main compares it with its
    // own scan and records scan values, never renderer-supplied ones.
    if (extra.length > 0) throw new TypeError('setModulePackConsent takes three arguments');
    const id = requireString(packId, 'packId');
    const on = requireBoolean(granted, 'granted');
    if (!on) {
      if (expected !== undefined) {
        throw new TypeError('setModulePackConsent revoke takes no expected');
      }
      return deps.setModulePackConsent(id, false);
    }
    return deps.setModulePackConsent(id, true, requireConsentExpected(expected));
  });

  handle(
    IPC_CHANNELS.setModulePackModulePermissions,
    (_event, packId, moduleId, permissions, ...extra) => {
      if (extra.length > 0) {
        throw new TypeError('setModulePackModulePermissions takes three arguments');
      }
      const id = requireString(packId, 'packId');
      const mod = requireString(moduleId, 'moduleId');
      if (permissions === null) return deps.setModulePackModulePermissions(id, mod, null);
      if (
        !Array.isArray(permissions) ||
        permissions.length > PACK_PERMISSIONS.length ||
        !permissions.every(
          (item) =>
            typeof item === 'string' && (PACK_PERMISSIONS as readonly string[]).includes(item),
        )
      ) {
        throw new TypeError('permissions must be null or an array of pack permissions');
      }
      return deps.setModulePackModulePermissions(id, mod, permissions as PackPermission[]);
    },
  );

  function requireImportKind(value: unknown): 'archive' | 'folder' {
    if (value !== 'archive' && value !== 'folder') {
      throw new TypeError('import kind must be archive or folder');
    }
    return value;
  }

  function requireToken(value: unknown): string {
    const token = requireString(value, 'token');
    if (token.length === 0) throw new TypeError('token must be non-empty');
    if (token.length > 256) throw new TypeError('token is too long');
    return token;
  }

  handle(IPC_CHANNELS.prepareModulePackImport, async (event, kind, ...extra) => {
    if (extra.length > 0) throw new TypeError('prepareModulePackImport takes one argument');
    const importKind = requireImportKind(kind);
    const prepare = deps.prepareModulePackImport;
    if (!prepare) return { ok: false, reason: 'unsupported' };
    const envPath = deps.e2e === true ? process.env['LAYOUTAPP_E2E_MODULEPACK_IMPORT'] : undefined;
    let sourcePath: string | null = null;
    if (typeof envPath === 'string' && envPath.trim().length > 0) {
      sourcePath = envPath;
    } else {
      const window = BrowserWindow.fromWebContents(event.sender);
      const options: OpenDialogOptions =
        importKind === 'archive'
          ? {
              properties: ['openFile'],
              filters: [{ name: 'Module pack', extensions: ['lmpack'] }],
            }
          : { properties: ['openDirectory'] };
      const result = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options);
      if (!result.canceled) sourcePath = result.filePaths[0] ?? null;
    }
    if (sourcePath === null) return { ok: false, reason: 'cancelled' };
    return prepare(sourcePath);
  });

  handle(IPC_CHANNELS.confirmModulePackImport, (_event, token, ...extra) => {
    if (extra.length > 0) throw new TypeError('confirmModulePackImport takes one argument');
    const value = requireToken(token);
    const confirm = deps.confirmModulePackImport;
    if (!confirm) return { ok: false, reason: 'unsupported' };
    return confirm(value);
  });

  handle(IPC_CHANNELS.cancelModulePackImport, (_event, token, ...extra) => {
    if (extra.length > 0) throw new TypeError('cancelModulePackImport takes one argument');
    const value = requireToken(token);
    const cancel = deps.cancelModulePackImport;
    if (!cancel) return { ok: false, reason: 'unsupported' };
    return cancel(value);
  });

  handle(IPC_CHANNELS.uninstallModulePack, (_event, packId, ...extra) => {
    if (extra.length > 0) throw new TypeError('uninstallModulePack takes one argument');
    const id = requireString(packId, 'packId');
    const uninstall = deps.uninstallModulePack;
    if (!uninstall) return { ok: false, reason: 'unsupported' };
    return uninstall(id);
  });

  function requireModulePackStorageRequest(value: unknown): ModulePackStorageRequest {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new TypeError('storage request must be an object');
    }
    const raw = value as Record<string, unknown>;
    const keys = Object.keys(raw).sort().join(',');
    if (raw['op'] === 'keys' && keys === 'op') return { op: 'keys' };
    if (
      (raw['op'] === 'get' || raw['op'] === 'remove') &&
      keys === 'key,op' &&
      isValidStorageKey(raw['key'])
    ) {
      return { op: raw['op'], key: raw['key'] };
    }
    if (raw['op'] === 'set' && keys === 'key,op,value' && isValidStorageKey(raw['key'])) {
      const bytes = storageValueBytes(raw['value']);
      if (bytes === null || bytes > STORAGE_MAX_VALUE_BYTES) {
        throw new TypeError('storage value is not a bounded JSON value');
      }
      return { op: 'set', key: raw['key'], value: raw['value'] };
    }
    throw new TypeError('storage request is invalid');
  }

  handle(IPC_CHANNELS.modulePackStorage, (_event, packId, moduleId, request, ...extra) => {
    if (extra.length > 0) throw new TypeError('modulePackStorage takes three arguments');
    const id = requireString(packId, 'packId');
    const mod = requireString(moduleId, 'moduleId');
    const parsed = requireModulePackStorageRequest(request);
    const operate = deps.modulePackStorage;
    if (!operate) return { ok: false, reason: 'unsupported' };
    return operate(id, mod, parsed);
  });

  handle(IPC_CHANNELS.deleteModulePackData, (_event, packId, ...extra) => {
    if (extra.length > 0) throw new TypeError('deleteModulePackData takes one argument');
    const id = requireString(packId, 'packId');
    const deleteData = deps.deleteModulePackData;
    if (!deleteData) return { ok: false, reason: 'unsupported' };
    return deleteData(id);
  });

  handle(IPC_CHANNELS.modulePackNetworkFetch, (_event, packId, moduleId, request, ...extra) => {
    if (extra.length > 0) throw new TypeError('modulePackNetworkFetch takes three arguments');
    const id = requireString(packId, 'packId');
    const mod = requireString(moduleId, 'moduleId');
    const parsed = validateNetworkFetchRequest(request);
    if (parsed === null) throw new TypeError('network fetch request is invalid');
    const fetchPack = deps.modulePackNetworkFetch;
    if (!fetchPack) {
      return { ok: false, reason: 'unsupported', message: 'network fetch is unavailable' };
    }
    return fetchPack(id, mod, parsed);
  });

  handle(IPC_CHANNELS.modulePackFiles, (event, packId, moduleId, request, ...extra) => {
    if (extra.length > 0) throw new TypeError('modulePackFiles takes three arguments');
    const id = requireString(packId, 'packId');
    const mod = requireString(moduleId, 'moduleId');
    // Exact field set per op; a renderer-supplied permission or path has
    // no field to ride in on. The dialog title is host-built (renderer
    // core), and main sanitizes it again.
    const parsed = validateFilesRequest(request, true);
    if (parsed === null) throw new TypeError('files request is invalid');
    if (
      parsed.op === 'writeText' &&
      new TextEncoder().encode(parsed.text).length > FILES_MAX_TEXT_BYTES
    ) {
      return { ok: false, reason: 'quota-exceeded', message: 'file text exceeds 1 MiB' };
    }
    const operate = deps.modulePackFiles;
    if (!operate) {
      return { ok: false, reason: 'unsupported', message: 'files are unavailable' };
    }
    // The native dialog is parented to the sender's window.
    return operate(id, mod, parsed, BrowserWindow.fromWebContents(event.sender));
  });

  handle(IPC_CHANNELS.modulePackFolders, (event, packId, moduleId, request, ...extra) => {
    if (extra.length > 0) throw new TypeError('modulePackFolders takes three arguments');
    const id = requireString(packId, 'packId');
    const mod = requireString(moduleId, 'moduleId');
    // Exact field set per op; a renderer-supplied permission or absolute
    // path has no field to ride in on, and relative paths are validated
    // here and again in main. The dialog title is host-built (renderer
    // core), and main sanitizes it again.
    const parsed = validateFoldersRequest(request, true);
    if (parsed === null) throw new TypeError('folders request is invalid');
    const operate = deps.modulePackFolders;
    if (!operate) {
      return { ok: false, reason: 'unsupported', message: 'folders are unavailable' };
    }
    // The native dialog is parented to the sender's window.
    return operate(id, mod, parsed, BrowserWindow.fromWebContents(event.sender));
  });

  // Secret management is host-renderer only (M4a-1): these channels are not
  // reachable from pack code, values are write-only, and main re-derives
  // authorization from its own scan/grant. Error messages never carry the
  // value, a path, or a file name.
  handle(IPC_CHANNELS.modulePackSecretStatus, (_event, packId, ...extra) => {
    if (extra.length > 0) throw new TypeError('modulePackSecretStatus takes one argument');
    const id = requireString(packId, 'packId');
    const status = deps.modulePackSecretStatus;
    if (!status) return { ok: false, reason: 'unsupported' };
    return status(id);
  });

  handle(IPC_CHANNELS.modulePackSecretSet, (_event, packId, secretId, value, ...extra) => {
    if (extra.length > 0) throw new TypeError('modulePackSecretSet takes three arguments');
    const id = requireString(packId, 'packId');
    if (!isValidSecretId(secretId)) throw new TypeError('secretId is invalid');
    if (typeof value !== 'string' || value.length > 8192) {
      throw new TypeError('secret value is invalid');
    }
    const set = deps.modulePackSecretSet;
    if (!set) return { ok: false, reason: 'unsupported' };
    return set(id, secretId, value);
  });

  handle(IPC_CHANNELS.modulePackSecretClear, (_event, packId, secretId, ...extra) => {
    if (extra.length > 0) throw new TypeError('modulePackSecretClear takes two arguments');
    const id = requireString(packId, 'packId');
    if (!isValidSecretId(secretId)) throw new TypeError('secretId is invalid');
    const clear = deps.modulePackSecretClear;
    if (!clear) return { ok: false, reason: 'unsupported' };
    return clear(id, secretId);
  });

  // Pack-facing presence check (M4a-2): forwarded by the bridge for the
  // caller's own pack/module instance. Main re-checks the live grant, the
  // module's declared permissions (M4b) and the served declaration; only a
  // boolean ever comes back.
  handle(IPC_CHANNELS.modulePackSecretHas, (_event, packId, moduleId, secretId, ...extra) => {
    if (extra.length > 0) throw new TypeError('modulePackSecretHas takes three arguments');
    const id = requireString(packId, 'packId');
    const mod = requireString(moduleId, 'moduleId');
    if (!isValidSecretId(secretId)) throw new TypeError('secretId is invalid');
    const has = deps.modulePackSecretHas;
    if (!has) {
      return { ok: false, reason: 'unsupported', message: 'secrets are unavailable' };
    }
    return has(id, mod, secretId);
  });

  handle(IPC_CHANNELS.appMetrics, () => deps.getAppMetrics());

  handle(IPC_CHANNELS.setFullscreen, (event, on) => {
    senderWindow(event).setFullScreen(requireBoolean(on, 'on'));
  });

  handle(IPC_CHANNELS.isFullscreen, (event) => senderWindow(event).isFullScreen());

  handle(IPC_CHANNELS.quit, () => {
    app.quit();
  });

  on(IPC_CHANNELS.beforeQuitDone, (event) => {
    deps.ackQuitFrom(event.sender);
  });

  on(IPC_CHANNELS.flushDone, (event, success) => {
    deps.ackFlushFrom(event.sender, success === true);
  });
}

function senderWindow(event: IpcMainInvokeEvent): BrowserWindow {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) throw new Error('IPC sender has no BrowserWindow');
  return window;
}
