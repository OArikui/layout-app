/**
 * Host boundary shared by the renderer, the preload bridge and the tests.
 *
 * The renderer must only use this interface (never `electron` or Node modules).
 * `ElectronHost` (preload) and `BrowserHost` (localStorage) implement it; see
 * docs/DESIGN.md 3.2.
 */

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
} from './modulepack-loader';
import type { NetworkSettingsValues } from './network-settings';
import type { PackPermission } from './modulepack';
import type { AppMetrics, ResourcesRuntimePolicy } from './resources';
import type {
  StorageApplyOptions,
  StorageChangeRequest,
  StorageChangeResult,
  StorageInfo,
  StoragePreview,
} from './storage';

export type HostKind = 'electron' | 'browser';

export interface HostAPI {
  readonly kind: HostKind;
  /** Label of the current window (the main window is 'main'). */
  readonly windowLabel: string;

  /** Returns the stored text, or null when the name does not exist. */
  load(name: string): Promise<string | null>;
  /** Atomically stores text under a validated name. */
  save(name: string, text: string): Promise<void>;
  /** Removes a stored name; missing names are ignored. */
  remove(name: string): Promise<void>;
  /** Stored names that start with `prefix` (the prefix is included), sorted. */
  list(prefix: string): Promise<string[]>;

  /** Absolute path of the data directory (a placeholder in the browser). */
  dataPath(): Promise<string>;

  /**
   * Installed module packs discovered by main with enable/disable state and
   * diagnostics (declaration metadata only; never code or raw file contents).
   * No arguments are sent over IPC.
   */
  listModulePacks(): Promise<ModulePackScanResult>;
  /**
   * Persists a pack toggle in `modulepack.state`. Disabling stops running
   * instances immediately (via onModulePackUnload); enabling also applies
   * immediately (via onModulePackApply).
   */
  setModulePackEnabled(packId: string, enabled: boolean): Promise<ModulePackSetEnabledResult>;
  /**
   * Persists execution consent for a pack. When granting, `expected` is what
   * the consent dialog showed; main records only if its own fresh scan still
   * matches it exactly ('changed' otherwise) and always records scan values.
   * Revoking stops running instances immediately; granting also applies
   * immediately.
   */
  setModulePackConsent(
    packId: string,
    granted: boolean,
    expected?: ModulePackConsentExpected,
  ): Promise<ModulePackSetConsentResult>;
  /**
   * Sets one module's user permission cap (D6); null clears the cap so the
   * module inherits the pack grant again. Main validates against its own
   * scan and grant; a cap beyond the pack grant is refused, not truncated.
   */
  setModulePackModulePermissions(
    packId: string,
    moduleId: string,
    permissions: readonly PackPermission[] | null,
  ): Promise<ModulePackSetModulePermissionsResult>;
  /**
   * Runs when main stops a pack live (consent revoked, disabled,
   * uninstalled, or replaced). Every window receives it, including the one
   * that made the change.
   */
  onModulePackUnload(handler: (event: ModulePackUnloadEvent) => void): void;
  /**
   * Runs when main reconciles a pack's live state after grant/enable/
   * import/replace/uninstall (v0.5.0). Every window receives it.
   */
  onModulePackApply(handler: (event: ModulePackApplyEvent) => void): void;
  /**
   * Opens the native file or folder picker in main and validates/copies the
   * selection into hidden staging. The selected path never reaches the renderer.
   */
  prepareModulePackImport(kind: 'archive' | 'folder'): Promise<ModulePackImportPrepareResult>;
  /** Commits a prepared import atomically using only the single-use token. */
  confirmModulePackImport(token: string): Promise<ModulePackImportConfirmResult>;
  /** Cancels a prepared import; main removes its staging folder. */
  cancelModulePackImport(token: string): Promise<ModulePackImportCancelResult>;
  /** Removes an installed pack folder and its disabled-state entry (not builtin). */
  uninstallModulePack(packId: string): Promise<ModulePackUninstallResult>;
  /**
   * One private-storage operation for a running module (M3c-2). Main checks
   * the live grant (including `storage`) and quotas; the renderer only
   * forwards the bridge request for its own pack/module instance.
   */
  modulePackStorage(
    packId: string,
    moduleId: string,
    request: ModulePackStorageRequest,
  ): Promise<ModulePackStorageResult>;
  /** Deletes a pack's private storage data (settings user action). */
  deleteModulePackData(packId: string): Promise<ModulePackDeleteDataResult>;
  /**
   * One main-proxied HTTPS request for a running module (M3c-4). Main checks
   * the live grant, granted hosts and the module's declared permissions
   * (M4b); the renderer only forwards the bridge request for its own
   * pack/module instance.
   */
  modulePackNetworkFetch(
    packId: string,
    moduleId: string,
    request: ModulePackNetworkFetchRequest,
  ): Promise<ModulePackNetworkFetchResult>;
  /**
   * One user-chosen-file operation for a running module (M3c-5). Main runs
   * the native dialog and checks the live grant; the renderer only
   * forwards the bridge request for its own pack/module instance and adds
   * the host-built dialog title. Paths never reach the renderer.
   */
  modulePackFiles(
    packId: string,
    moduleId: string,
    request: ModulePackFilesRequest,
  ): Promise<ModulePackFilesResult>;
  /**
   * One user-chosen-folder operation for a running module (M4c,
   * read-only). Main runs the native directory dialog and checks the
   * live grant; the renderer only forwards the bridge request for its
   * own pack/module instance and adds the host-built dialog title.
   * Paths never reach the renderer.
   */
  modulePackFolders(
    packId: string,
    moduleId: string,
    request: ModulePackFoldersRequest,
  ): Promise<ModulePackFoldersResult>;
  /**
   * Secret presence for the settings pane (M4a-1, host renderer only; never
   * exposed to pack code). Main re-scans the pack and requires a live
   * `secrets` grant; values are never returned.
   */
  modulePackSecretStatus(packId: string): Promise<ModulePackSecretStatusResult>;
  /** Stores one secret value (settings input only; main encrypts at rest). */
  modulePackSecretSet(
    packId: string,
    secretId: string,
    value: string,
  ): Promise<ModulePackSecretWriteResult>;
  /** Deletes one stored secret value. */
  modulePackSecretClear(packId: string, secretId: string): Promise<ModulePackSecretWriteResult>;
  /**
   * Pack-facing secret presence (M4a-2, bridge `secrets.has`). Main checks
   * the live `secrets` grant, the module's declared permissions (M4b) and
   * the served declaration; an undeclared id is `invalid-params`, calls are
   * rate limited per pack, and no value is ever returned.
   */
  modulePackSecretHas(
    packId: string,
    moduleId: string,
    secretId: string,
  ): Promise<ModulePackSecretHasResult>;

  /** Storage resolution for the settings dialog (T13). */
  storageInfo(): Promise<StorageInfo>;
  /** Validates a change and reports conflicts/restart without writing anything. */
  previewStorage(request: StorageChangeRequest): Promise<StoragePreview>;
  /** Writes location.json; moving files is optional and never overwrites by default. */
  setStorage(request: StorageChangeRequest, options?: StorageApplyOptions): Promise<StorageChangeResult>;
  /** Native folder picker; null when cancelled or unsupported (browser). */
  pickFolder(defaultPath?: string): Promise<string | null>;
  /** Opens a storage folder in the OS file manager. */
  openFolder(path: string): Promise<void>;
  /** Relaunches the app after flushing layouts (before-quit flow). */
  restart(): Promise<void>;

  /** Labels of the extra windows that were open when the app last exited. */
  listWindows(): Promise<string[]>;
  /** Opens (or focuses) an extra window. */
  openWindow(label: string, title: string): Promise<void>;

  /** Tray + resource-saving policy (T16). Applied live where possible. */
  applyResources(policy: ResourcesRuntimePolicy): Promise<void>;
  /** Module-pack network proxy/CA settings (v0.5.0). Applied live in main. */
  applyNetworkSettings(settings: NetworkSettingsValues): Promise<void>;
  /** Sanitized app.getAppMetrics() snapshot for the resource monitor. */
  appMetrics(): Promise<AppMetrics>;

  setFullscreen(on: boolean): Promise<void>;
  isFullscreen(): Promise<boolean>;

  /**
   * Runs when the main process needs the layouts on disk before destroying the
   * windows (releaseWhenHidden). Handlers must save, not close anything.
   */
  onFlush(handler: () => Promise<void> | void): void;
  /** Status-bar notices from the main process (e.g. a fallback layout). */
  onNotice(handler: (message: string) => void): void;

  /**
   * Registers a handler that should run when the app is about to quit.
   *
   * BrowserHost: runs on `beforeunload`.
   * ElectronHost: the main process sends `host:before-quit` to every window when
   * quitting starts. The preload waits for all registered handlers to settle and
   * replies with `host:before-quit-done`; main quits after all replies or after
   * 1.5 s. Handlers must only save — main owns the actual quitting.
   */
  onBeforeQuit(handler: () => Promise<void> | void): void;
  quit(): Promise<void>;
}
