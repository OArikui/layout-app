// Module packs settings pane (M2b): list scanned packs, inspect diagnostics and
// toggle enable/disable. Toggling only writes `modulepack.state`; pack code is
// never loaded and changes take effect after restart.
import type { HostAPI } from '../../shared/host';
import type {
  ModulePackImportCancelResult,
  ModulePackImportConfirmResult,
  ModulePackImportFailure,
  ModulePackImportPrepareResult,
  ModulePackLoadResult,
  ModulePackScanResult,
  ModulePackSetConsentResult,
  ModulePackSetConsentErrorReason,
  ModulePackSetModulePermissionsErrorReason,
  ModulePackSetEnabledErrorReason,
  ModulePackSetEnabledResult,
  ModulePackUninstallResult,
} from '../../shared/modulepack-loader';
import type { ModulePackConsent } from '../../shared/modulepack-consent';
import type { PackPermission } from '../../shared/modulepack';
import { STORAGE_MAX_PACK_BYTES } from '../../shared/modulepack-bridge';
import { getLang, t } from '../i18n';
import type { Key } from '../i18n';
import type { Lang } from '../layout/types';
import {
  getModulePackKeymapDiagnostics,
  setModulePackCatalog,
} from '../modulepack-status';
import { createButton } from '../ui/button';
import type { ButtonWidget } from '../ui/button';
import { showConfirm } from '../ui/confirm';
import { createTextField } from '../ui/text-field';
import type { TextFieldWidget } from '../ui/text-field';
import { createToggle } from '../ui/toggle';
import type { ToggleWidget } from '../ui/toggle';
import { showModulePackConsentConfirm } from './modulepack-consent-confirm';
import { createModulePermissionTable } from './modulepack-permission-table';
import { showModulePackImportConfirm } from './modulepack-import-confirm';
import type { SettingsStore } from './store';

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export interface ModulePacksSection {
  el: HTMLElement;
  dispose(): void;
}

function metaRow(label: string, value: string): HTMLElement {
  const row = h('div', 'modulepack-meta-row');
  row.append(h('span', 'modulepack-meta-label', label), h('span', 'modulepack-meta-value', value));
  return row;
}

function packKey(pack: ModulePackLoadResult): string {
  return pack.manifest?.id ?? pack.dirName;
}

/** A granted-but-disabled pack must not read as if it were running. */
function consentLabel(consent: ModulePackConsent, enabled: boolean): string {
  if (consent !== 'granted') return t('settings.modulepacks.consent.required');
  return enabled
    ? t('settings.modulepacks.consent.granted')
    : t('settings.modulepacks.consent.grantedDisabled');
}

function reasonText(
  reason:
    | ModulePackSetEnabledErrorReason
    | ModulePackSetConsentErrorReason
    | ModulePackSetModulePermissionsErrorReason,
): string {
  return t(`settings.modulepacks.reason.${reason}`);
}

function interpolate(template: string, vars: Record<string, string>): string {
  let text = template;
  for (const [name, value] of Object.entries(vars)) {
    text = text.split(`{${name}}`).join(value);
  }
  return text;
}

function failureText(failure: ModulePackImportFailure): string {
  const base = t(`settings.modulepacks.error.${failure.reason}` as Key);
  return failure.detail === undefined ? base : `${base} (${failure.detail})`;
}

interface SecretRowControls {
  input: TextFieldWidget;
  save: ButtonWidget;
  clear: ButtonWidget;
  status: HTMLElement;
}

interface SecretSectionState {
  /** Enabled + fully consented: status/set allowed (main enforces the same). */
  eligible: boolean;
  /** Valid pack declaring the secret: deletion allowed even when not eligible. */
  clearable: boolean;
  unavailable: boolean;
  /** Plaintext-equivalent storage (D5): allowed, but warned about. */
  plaintext: boolean;
  note: HTMLElement;
  protectionNote: HTMLElement;
  rows: Map<string, SecretRowControls>;
}

function permissionsLabel(permissions: readonly PackPermission[]): string {
  if (permissions.length === 0) return t('settings.modulepacks.permissionsNone');
  return permissions
    .map((permission) => t(`settings.modulepacks.permission.${permission}` as Key))
    .join(', ');
}

export function createModulePacksSection(
  host: HostAPI,
  settings: Pick<SettingsStore, 'removeModulePackEntries'>,
): ModulePacksSection {
  const el = h('div', 'settings-modulepacks');
  el.dataset.modulepacksSection = 'true';

  const header = h('div', 'settings-pane-head');
  header.append(h('div', 'settings-section-title', t('settings.modulepacks')));
  const importArchiveButton = createButton({
    label: t('settings.modulepacks.importArchive'),
    className: 'modulepacks-import-archive',
    onClick: () => void startImport('archive'),
  });
  importArchiveButton.el.dataset.modulepackImport = 'archive';
  const importFolderButton = createButton({
    label: t('settings.modulepacks.importFolder'),
    className: 'modulepacks-import-folder',
    onClick: () => void startImport('folder'),
  });
  importFolderButton.el.dataset.modulepackImport = 'folder';
  const reloadButton = createButton({
    label: t('settings.modulepacks.reload'),
    className: 'modulepacks-reload',
    onClick: () => {
      if (!isBusy()) void reloadPacks(false);
    },
  });
  const openFolder = createButton({
    label: t('settings.modulepacks.openFolder'),
    className: 'modulepacks-open-folder',
    onClick: () => {
      void host
        .storageInfo()
        .then((info) => host.openFolder(info.categories.modulepacks.path))
        .catch((error: unknown) => {
          if (!disposed) showMessage(error instanceof Error ? error.message : String(error), true);
        });
    },
  });
  header.append(importArchiveButton.el, importFolderButton.el, reloadButton.el, openFolder.el);

  const note = h('div', 'settings-note', t('settings.modulepacks.note'));
  const notice = h('div', 'dlg-notice modulepacks-restart');
  notice.dataset.modulepacksRestart = 'true';
  const message = h('div', 'dlg-msg modulepacks-message');
  message.dataset.modulepacksMessage = 'true';
  message.setAttribute('role', 'status');
  const warningsBox = h('div', 'modulepacks-warnings');
  warningsBox.dataset.modulepacksWarnings = 'true';
  const list = h('div', 'modulepacks-list');
  list.dataset.modulepacksList = 'true';

  el.append(header, note, notice, message, warningsBox, list);

  let disposed = false;
  let loading = false;
  let scan: ModulePackScanResult | null = null;
  const initialEnabled = new Map<string, boolean>();
  const localEnabled = new Map<string, boolean>();
  const initialConsent = new Map<string, ModulePackConsent>();
  const localConsent = new Map<string, ModulePackConsent>();
  const listWidgets: Array<{ destroy(): void }> = [];
  const toggles = new Map<string, ToggleWidget>();
  const toggleableIds = new Set<string>();
  const uninstallButtons = new Map<string, ButtonWidget>();
  const consentButtons = new Map<string, ButtonWidget>();
  const deleteDataButtons = new Map<string, ButtonWidget>();
  const consentStatuses = new Map<string, HTMLElement>();
  const secretSections = new Map<string, SecretSectionState>();
  let renderGeneration = 0;
  const badges = new Map<string, HTMLElement>();
  const rows = new Map<string, HTMLElement>();
  let restartButton: ButtonWidget | null = null;
  let importInProgress = false;
  let uninstallInProgress = false;
  let consentInProgress = false;
  let secretInProgress = false;
  let modulePermissionsInProgress = false;

  openFolder.el.disabled = host.kind === 'browser';

  function showMessage(text: string, isError: boolean): void {
    message.textContent = text;
    message.classList.toggle('is-error', isError);
  }

  function destroyListWidgets(): void {
    for (const widget of listWidgets) widget.destroy();
    listWidgets.length = 0;
    toggles.clear();
    toggleableIds.clear();
    uninstallButtons.clear();
    consentButtons.clear();
    deleteDataButtons.clear();
    consentStatuses.clear();
    secretSections.clear();
    renderGeneration += 1;
    badges.clear();
    rows.clear();
  }

  function isBusy(): boolean {
    return (
      loading ||
      importInProgress ||
      uninstallInProgress ||
      consentInProgress ||
      secretInProgress ||
      modulePermissionsInProgress
    );
  }

  // While an import/uninstall (or a reload) runs, every control that could
  // race it is disabled: toggles, reload, import and uninstall buttons.
  // Invalid packs' toggles stay disabled even when not busy.
  function syncBusyControls(): void {
    const disabled = isBusy();
    importArchiveButton.setDisabled(disabled);
    importFolderButton.setDisabled(disabled);
    reloadButton.setDisabled(disabled);
    for (const button of uninstallButtons.values()) button.setDisabled(disabled);
    for (const button of consentButtons.values()) button.setDisabled(disabled);
    for (const button of deleteDataButtons.values()) button.setDisabled(disabled);
    for (const [id, toggle] of toggles) {
      toggle.el.disabled = disabled || !toggleableIds.has(id);
    }
    // Per-module permission toggles (M4): disabled while busy, above all
    // while a cap change is in flight — a second click would compute its
    // cap from the stale table and could undo the first restriction.
    for (const button of el.querySelectorAll<HTMLButtonElement>(
      '[data-modulepack-permission-toggle]',
    )) {
      button.disabled = disabled;
    }
    for (const section of secretSections.values()) {
      for (const row of section.rows.values()) {
        const inputDisabled = disabled || !section.eligible || section.unavailable;
        row.input.setDisabled(inputDisabled);
        row.save.setDisabled(inputDisabled);
        // Deletion stays available when encryption is unavailable and while
        // the pack is disabled/unconsented: removing ciphertext must always
        // be possible for a valid pack declaring the secret.
        row.clear.setDisabled(disabled || !section.clearable);
      }
    }
  }

  function clearList(): void {
    destroyListWidgets();
    list.textContent = '';
    warningsBox.textContent = '';
  }

  function updateRestartNotice(): void {
    // Live apply (v0.5.0): grant/enable/import/replace/uninstall all take
    // effect immediately, so there is no restart notice anymore.
    notice.textContent = '';
    restartButton?.destroy();
    restartButton = null;
  }

  function updateRowState(packId: string, enabled: boolean): void {
    const row = rows.get(packId);
    if (row) row.dataset.modulepackEnabled = String(enabled);
    const badge = badges.get(packId);
    if (badge) {
      badge.textContent = enabled
        ? t('settings.modulepacks.status.enabled')
        : t('settings.modulepacks.status.disabled');
      badge.className = `settings-badge modulepack-badge ${
        enabled ? 'modulepack-badge--enabled' : 'modulepack-badge--disabled'
      }`;
    }
    const consent = localConsent.get(packId);
    if (consent !== undefined) updateConsentState(packId, consent);
  }

  function updateConsentState(packId: string, consent: ModulePackConsent): void {
    const row = rows.get(packId);
    if (row) row.dataset.modulepackConsent = consent;
    const status = consentStatuses.get(packId);
    if (!status) return;
    status.textContent = consentLabel(consent, localEnabled.get(packId) ?? true);
    status.className = `modulepack-meta-value modulepack-consent-status ${
      consent === 'granted'
        ? 'modulepack-consent-status--granted'
        : 'modulepack-consent-status--required'
    }`;
  }

  async function changeConsent(pack: ModulePackLoadResult, grant: boolean): Promise<void> {
    if (disposed || isBusy()) return;
    const id = packKey(pack);
    const name = pack.manifest ? pack.manifest.name[getLang()] : pack.dirName;
    if (grant) {
      const confirmed = await showModulePackConsentConfirm({
        name,
        permissions: pack.permissions,
        modules: (pack.manifest?.modules ?? []).map((mod) => ({
          id: mod.id,
          title: mod.title[getLang()],
          permissions: mod.permissions ?? null,
        })),
        networkHosts: pack.manifest?.network?.hosts ?? [],
        secrets: (pack.manifest?.secrets ?? []).map((secret) => ({
          id: secret.id,
          label: secret.label[getLang()],
          hosts: secret.hosts,
        })),
      });
      if (!confirmed || disposed) return;
    }
    consentInProgress = true;
    syncBusyControls();
    showMessage('', false);
    let result: ModulePackSetConsentResult;
    try {
      result = await host.setModulePackConsent(
        id,
        grant,
        grant
          ? {
              version: pack.manifest?.version ?? '',
              permissions: [...pack.permissions],
              networkHosts: [...(pack.manifest?.network?.hosts ?? [])].sort(),
              secrets: (pack.manifest?.secrets ?? [])
                .map((secret) => ({ id: secret.id, hosts: [...secret.hosts].sort() }))
                .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
            }
          : undefined,
      );
    } catch (error) {
      result = { ok: false, reason: 'write-failed' };
      console.warn('module pack consent change failed', error);
    }
    if (disposed) return;
    try {
      if (result.ok) {
        const consent: ModulePackConsent = grant ? 'granted' : 'required';
        localConsent.set(id, consent);
        updateConsentState(id, consent);
        await reloadPacks(false, true);
      } else {
        showMessage(reasonText(result.reason), true);
        // The pack changed under the dialog: show the fresh contents.
        if (result.reason === 'changed') await reloadPacks(false, true);
      }
    } finally {
      consentInProgress = false;
      if (!disposed) {
        syncBusyControls();
        updateRestartNotice();
      }
    }
  }

  async function togglePack(pack: ModulePackLoadResult, next: boolean): Promise<void> {
    if (disposed || importInProgress || uninstallInProgress) return;
    const id = packKey(pack);
    const previous = localEnabled.get(id) ?? pack.enabled;
    const toggle = toggles.get(id);
    if (toggle) toggle.el.disabled = true;
    localEnabled.set(id, next);
    updateRowState(id, next);
    showMessage('', false);
    let result: ModulePackSetEnabledResult;
    try {
      result = await host.setModulePackEnabled(id, next);
    } catch (error) {
      result = { ok: false, reason: 'write-failed' };
      console.warn('module pack toggle failed', error);
    }
    if (disposed) return;
    if (result.ok) {
      syncBusyControls();
      updateRestartNotice();
      return;
    }
    localEnabled.set(id, previous);
    if (toggle) toggle.setChecked(previous);
    syncBusyControls();
    updateRowState(id, previous);
    showMessage(reasonText(result.reason), true);
    updateRestartNotice();
  }

  async function changeModulePermissions(
    packId: string,
    moduleId: string,
    cap: PackPermission[],
  ): Promise<void> {
    // M4: one cap change at a time. The table computes each cap from the
    // last rendered state, so a rapid second click would be based on a
    // stale cap and could silently lift the first restriction. The
    // toggles are disabled while this runs (syncBusyControls); this guard
    // also covers clicks already queued before the disable landed.
    if (disposed || isBusy()) return;
    modulePermissionsInProgress = true;
    syncBusyControls();
    showMessage('', false);
    try {
      let result;
      try {
        result = await host.setModulePackModulePermissions(packId, moduleId, cap);
      } catch (error) {
        result = { ok: false as const, reason: 'write-failed' as const };
        console.warn('module pack permission change failed', error);
      }
      if (disposed) return;
      if (result.ok) await reloadPacks(false, true);
      else showMessage(reasonText(result.reason), true);
    } finally {
      modulePermissionsInProgress = false;
      if (!disposed) syncBusyControls();
    }
  }

  async function startImport(kind: 'archive' | 'folder'): Promise<void> {
    if (disposed || importInProgress || uninstallInProgress || loading) return;
    importInProgress = true;
    syncBusyControls();
    showMessage('', false);
    try {
      let prepared: ModulePackImportPrepareResult;
      try {
        prepared = await host.prepareModulePackImport(kind);
      } catch (error) {
        console.warn('module pack import prepare failed', error);
        prepared = { ok: false as const, reason: 'fs-error' as const };
      }
      if (disposed) {
        if (prepared.ok) void host.cancelModulePackImport(prepared.summary.token).catch(() => undefined);
        return;
      }
      if (!prepared.ok) {
        if (prepared.reason !== 'cancelled') showMessage(failureText(prepared), true);
        return;
      }
      const summary = prepared.summary;
      const confirmed = await showModulePackImportConfirm(summary);
      if (disposed) {
        void host.cancelModulePackImport(summary.token).catch(() => undefined);
        return;
      }
      if (!confirmed) {
        let cancelResult: ModulePackImportCancelResult;
        try {
          cancelResult = await host.cancelModulePackImport(summary.token);
        } catch (error) {
          console.warn('module pack import cancel failed', error);
          cancelResult = { ok: false as const, reason: 'fs-error' as const };
        }
        if (!disposed && !cancelResult.ok) showMessage(failureText(cancelResult), true);
        return;
      }
      let confirmResult: ModulePackImportConfirmResult;
      try {
        confirmResult = await host.confirmModulePackImport(summary.token);
      } catch (error) {
        console.warn('module pack import confirm failed', error);
        confirmResult = { ok: false as const, reason: 'fs-error' as const };
      }
      if (disposed) return;
      if (!confirmResult.ok) {
        showMessage(failureText(confirmResult), true);
        return;
      }
      showMessage(
        interpolate(t('settings.modulepacks.importSuccess'), {
          name: summary.name[getLang()],
          version: summary.version,
        }),
        false,
      );
      await reloadPacks(false, true);
    } finally {
      importInProgress = false;
      if (!disposed) syncBusyControls();
    }
  }

  function setSecretStatus(row: SecretRowControls, set: boolean, broken = false): void {
    row.status.textContent = broken
      ? t('settings.modulepacks.secretsBroken')
      : set
        ? t('settings.modulepacks.secretsSet')
        : t('settings.modulepacks.secretsUnset');
    row.status.dataset.secretSet = String(set);
    row.status.dataset.secretBroken = String(broken);
  }

  /**
   * Protection note, split by state and platform: the abstract risk
   * warning while plaintext-equivalent (D5), the OS protection named for
   * main's platform while os-protected (never a blanket "Windows
   * account" claim), and hidden while unavailable or not yet known —
   * claiming protection then would be false.
   */
  function setSecretProtection(
    section: SecretSectionState,
    protection: string | undefined,
    platform?: string,
  ): void {
    section.plaintext = protection === 'plaintext-equivalent';
    if (protection === 'plaintext-equivalent') {
      section.protectionNote.textContent = t('settings.modulepacks.secretsPlaintextWarning');
      section.protectionNote.hidden = false;
    } else if (protection === 'os-protected') {
      section.protectionNote.textContent = t(
        platform === 'win32'
          ? 'settings.modulepacks.secretsProtectionWindows'
          : platform === 'darwin'
            ? 'settings.modulepacks.secretsProtectionDarwin'
            : platform === 'linux'
              ? 'settings.modulepacks.secretsProtectionLinux'
              : 'settings.modulepacks.secretsProtectionGeneric',
      );
      section.protectionNote.hidden = false;
    } else {
      section.protectionNote.textContent = '';
      section.protectionNote.hidden = true;
    }
    section.protectionNote.dataset.secretProtection = protection ?? 'unknown';
    if (platform !== undefined) section.protectionNote.dataset.secretPlatform = platform;
  }

  async function loadSecretStatus(
    packId: string,
    section: SecretSectionState,
    generation: number,
  ): Promise<void> {
    let result;
    try {
      result = await host.modulePackSecretStatus(packId);
    } catch {
      result = { ok: false as const, reason: 'write-failed' as const };
    }
    if (disposed || generation !== renderGeneration) return;
    if (result.ok) {
      setSecretProtection(section, result.protection, result.platform);
      for (const entry of result.secrets) {
        const row = section.rows.get(entry.id);
        if (row) setSecretStatus(row, entry.set, entry.broken === true);
      }
      return;
    }
    if (result.reason === 'unavailable') {
      section.unavailable = true;
      setSecretProtection(section, 'unavailable', result.platform);
      section.note.textContent = t('settings.modulepacks.secretsUnavailable');
      section.note.hidden = false;
    } else {
      section.eligible = false;
      section.note.textContent = t('settings.modulepacks.secretsConsentRequired');
      section.note.hidden = false;
    }
    syncBusyControls();
  }

  async function saveSecret(
    packId: string,
    secretId: string,
    section: SecretSectionState,
    row: SecretRowControls,
  ): Promise<void> {
    if (disposed || isBusy() || !section.eligible || section.unavailable) return;
    const value = row.input.getValue().trim();
    // The value never stays in the DOM: clear before validation and before
    // any await, so neither a failure nor a re-render can resurrect it.
    row.input.setValue('');
    if (value.length === 0 || value.length > 4096 || !/^[\x20-\x7e]+$/.test(value)) {
      showMessage(t('settings.modulepacks.secretsInvalid'), true);
      return;
    }
    secretInProgress = true;
    syncBusyControls();
    showMessage('', false);
    let result;
    try {
      result = await host.modulePackSecretSet(packId, secretId, value);
    } catch {
      result = { ok: false as const, reason: 'write-failed' as const };
    } finally {
      secretInProgress = false;
      if (!disposed) syncBusyControls();
    }
    if (disposed) return;
    if (result.ok) {
      if (result.protection !== undefined) {
        setSecretProtection(section, result.protection, result.platform);
      }
      setSecretStatus(row, true);
      showMessage(
        t(
          section.plaintext
            ? 'settings.modulepacks.secretsSavedPlaintext'
            : 'settings.modulepacks.secretsSaved',
        ),
        false,
      );
    } else if (result.reason === 'unavailable') {
      section.unavailable = true;
      setSecretProtection(section, 'unavailable', result.platform);
      section.note.textContent = t('settings.modulepacks.secretsUnavailable');
      section.note.hidden = false;
      syncBusyControls();
      showMessage(t('settings.modulepacks.secretsUnavailable'), true);
    } else if (result.reason === 'invalid-params') {
      showMessage(t('settings.modulepacks.secretsInvalid'), true);
    } else {
      showMessage(t('settings.modulepacks.secretsSaveFailed'), true);
    }
  }

  async function clearSecret(
    packId: string,
    secretId: string,
    section: SecretSectionState,
    row: SecretRowControls,
  ): Promise<void> {
    if (disposed || isBusy() || !section.clearable) return;
    row.input.setValue('');
    secretInProgress = true;
    syncBusyControls();
    showMessage('', false);
    let result;
    try {
      result = await host.modulePackSecretClear(packId, secretId);
    } catch {
      result = { ok: false as const, reason: 'write-failed' as const };
    } finally {
      secretInProgress = false;
      if (!disposed) syncBusyControls();
    }
    if (disposed) return;
    if (result.ok) {
      setSecretStatus(row, false);
      showMessage(t('settings.modulepacks.secretsCleared'), false);
    } else {
      showMessage(t('settings.modulepacks.secretsClearFailed'), true);
    }
  }

  function deletePackData(pack: ModulePackLoadResult): void {
    if (disposed || isBusy()) return;
    const id = packKey(pack);
    const name = pack.manifest ? pack.manifest.name[getLang()] : pack.dirName;
    void (async () => {
      const confirmed = await showConfirm({
        title: t('settings.modulepacks.deleteDataTitle'),
        message: interpolate(t('settings.modulepacks.deleteDataConfirm'), { name }),
        confirmLabel: t('settings.modulepacks.deleteData'),
        cancelLabel: t('settings.cancel'),
        danger: true,
      });
      if (!confirmed || disposed) return;
      consentInProgress = true;
      syncBusyControls();
      showMessage('', false);
      try {
        let ok = false;
        try {
          ok = (await host.deleteModulePackData(id)).ok;
        } catch (error) {
          console.warn('module pack data deletion failed', error);
        }
        if (disposed) return;
        showMessage(
          ok
            ? interpolate(t('settings.modulepacks.deleteDataSuccess'), { name })
            : t('settings.modulepacks.deleteDataFailed'),
          !ok,
        );
        if (ok) await reloadPacks(false, true);
      } finally {
        consentInProgress = false;
        if (!disposed) syncBusyControls();
      }
    })();
  }

  function uninstallPack(pack: ModulePackLoadResult): void {
    if (disposed || importInProgress || uninstallInProgress) return;
    const id = packKey(pack);
    const name = pack.manifest ? pack.manifest.name[getLang()] : pack.dirName;
    void (async () => {
      const confirmed = await showConfirm({
        title: t('settings.modulepacks.uninstallTitle'),
        message: interpolate(t('settings.modulepacks.uninstallConfirm'), { name }),
        confirmLabel: t('settings.modulepacks.uninstallConfirmLabel'),
        cancelLabel: t('settings.cancel'),
        danger: true,
      });
      if (!confirmed || disposed) return;
      uninstallInProgress = true;
      syncBusyControls();
      showMessage('', false);
      try {
        let result: ModulePackUninstallResult;
        try {
          result = await host.uninstallModulePack(id);
        } catch (error) {
          console.warn('module pack uninstall failed', error);
          result = { ok: false as const, reason: 'fs-error' as const };
        }
        if (!result.ok) {
          if (!disposed) showMessage(failureText(result), true);
          return;
        }
        // Delete the settings namespace even if the pane was closed while the
        // IPC ran: the pack folder is already gone, so skipping this would
        // leave orphaned editors.<packId>/... entries behind.
        let settingsRemoved = true;
        try {
          await settings.removeModulePackEntries(id);
        } catch (error) {
          console.warn('module pack settings cleanup failed', error);
          settingsRemoved = false;
        }
        if (disposed) return;
        showMessage(
          settingsRemoved
            ? interpolate(t('settings.modulepacks.uninstallSuccess'), { name })
            : t('settings.modulepacks.error.fs-error'),
          !settingsRemoved,
        );
        await reloadPacks(false, true);
      } finally {
        uninstallInProgress = false;
        if (!disposed) syncBusyControls();
      }
    })();
  }

  function statusBadge(pack: ModulePackLoadResult, enabled: boolean): HTMLElement {
    if (pack.status === 'invalid') {
      return h('span', 'settings-badge modulepack-badge modulepack-badge--invalid', t('settings.modulepacks.status.invalid'));
    }
    return h(
      'span',
      `settings-badge modulepack-badge ${
        enabled ? 'modulepack-badge--enabled' : 'modulepack-badge--disabled'
      }`,
      enabled
        ? t('settings.modulepacks.status.enabled')
        : t('settings.modulepacks.status.disabled'),
    );
  }

  function errorItem(error: ModulePackLoadResult['errors'][number]): HTMLElement {
    const item = h('li', 'modulepack-error');
    item.dataset.errorCode = error.code;
    item.dataset.errorPath = error.path;
    const code = h('code', 'modulepack-error-code', error.code);
    const path = h('span', 'modulepack-error-path', error.path.length > 0 ? error.path : '(root)');
    const text = h('span', 'modulepack-error-message', error.message);
    item.append(code, path, text);
    return item;
  }

  function appendBuiltinRow(): void {
    const item = h('div', 'modulepack-item modulepack-item--builtin');
    item.dataset.modulepackId = 'builtin';
    item.dataset.modulepackStatus = 'builtin';
    const row = h('div', 'modulepack-row');
    const info = h('div', 'modulepack-info');
    info.append(h('div', 'modulepack-name', t('settings.modulepacks.builtinName')));
    const meta = h('div', 'modulepack-meta');
    meta.append(metaRow(t('settings.modulepacks.id'), 'builtin'));
    meta.append(metaRow(t('settings.modulepacks.modules'), t('settings.modulepacks.builtinModules')));
    info.append(meta);
    const controls = h('div', 'modulepack-controls');
    controls.append(
      h('span', 'settings-badge modulepack-badge', t('settings.modulepacks.builtinBadge')),
    );
    row.append(info, controls);
    item.append(row);
    list.append(item);
  }

  function appendPack(pack: ModulePackLoadResult): void {
    const id = packKey(pack);
    const lang: Lang = getLang();
    const enabled = localEnabled.get(id) ?? pack.enabled;
    const consent = localConsent.get(id) ?? pack.consent;
    const manifest = pack.manifest;
    const name = manifest ? manifest.name[lang] : pack.dirName;
    const item = h('div', 'modulepack-item');
    item.dataset.modulepackId = id;
    item.dataset.dirName = pack.dirName;
    item.dataset.modulepackStatus = pack.status;
    item.dataset.modulepackEnabled = String(enabled);
    item.dataset.modulepackConsent = consent;
    const row = h('div', 'modulepack-row');
    const info = h('div', 'modulepack-info');
    info.append(h('div', 'modulepack-name', name));
    const meta = h('div', 'modulepack-meta');
    meta.append(metaRow(t('settings.modulepacks.id'), id));
    if (manifest) {
      if (pack.dirName !== manifest.id) {
        meta.append(metaRow(t('settings.modulepacks.folder'), pack.dirName));
      }
      meta.append(metaRow(t('settings.modulepacks.version'), manifest.version));
      if (manifest.author !== undefined) {
        meta.append(metaRow(t('settings.modulepacks.author'), manifest.author));
      }
      if (manifest.license !== undefined) {
        meta.append(metaRow(t('settings.modulepacks.license'), manifest.license));
      }
      const modules =
        manifest.modules.length === 0
          ? t('settings.modulepacks.noModules')
          : manifest.modules.map((mod) => `${mod.title[lang]} (${mod.id})`).join(', ');
      meta.append(metaRow(t('settings.modulepacks.modules'), modules));
      meta.append(
        metaRow(t('settings.modulepacks.permissions'), permissionsLabel(pack.permissions)),
      );
      if ((manifest.network?.hosts.length ?? 0) > 0) {
        const hostsRow = metaRow(
          t('settings.modulepacks.networkHosts'),
          (manifest.network?.hosts ?? []).join(', '),
        );
        hostsRow.dataset.modulepackNetworkHosts = id;
        meta.append(hostsRow);
      }
      if (pack.status === 'ok') {
        const consentRow = h('div', 'modulepack-meta-row');
        consentRow.dataset.modulepackConsentRow = 'true';
        const consentStatus = h(
          'span',
          `modulepack-meta-value modulepack-consent-status ${
            consent === 'granted'
              ? 'modulepack-consent-status--granted'
              : 'modulepack-consent-status--required'
          }`,
          consentLabel(consent, enabled),
        );
        consentStatuses.set(id, consentStatus);
        consentRow.append(
          h('span', 'modulepack-meta-label', t('settings.modulepacks.consent')),
          consentStatus,
        );
        meta.append(consentRow);
      }
      meta.append(
        metaRow(
          t('settings.modulepacks.assets'),
          interpolate(t('settings.modulepacks.assetsCount'), { count: String(pack.assetCount) }),
        ),
      );
      if (pack.permissions.includes('storage')) {
        const usageRow = metaRow(
          t('settings.modulepacks.storageUsage'),
          interpolate(t('settings.modulepacks.storageBytes'), {
            bytes: String(pack.storageBytes ?? 0),
            limit: String(STORAGE_MAX_PACK_BYTES),
          }),
        );
        usageRow.dataset.modulepackStorageUsage = id;
        meta.append(usageRow);
      }
    } else {
      meta.append(metaRow(t('settings.modulepacks.folder'), pack.dirName));
    }
    info.append(meta);

    const controls = h('div', 'modulepack-controls');
    const badge = statusBadge(pack, enabled);
    badges.set(id, badge);
    controls.append(badge);

    if (pack.status === 'ok' && manifest) {
      const toggle = createToggle({
        label: '',
        ariaLabel: `${name}: ${t('settings.modulepacks.toggleAria')}`,
        checked: enabled,
        className: 'modulepack-toggle',
        onChange: (checked) => void togglePack(pack, checked),
      });
      toggle.el.dataset.modulepackToggle = id;
      toggles.set(id, toggle);
      toggleableIds.add(id);
      listWidgets.push(toggle);
      controls.append(toggle.el);

      const grantable = consent !== 'granted';
      const consentButton = createButton({
        label: grantable
          ? t('settings.modulepacks.consent.grant')
          : t('settings.modulepacks.consent.revoke'),
        className: grantable ? 'modulepack-consent-grant' : 'modulepack-consent-revoke',
        onClick: () => void changeConsent(pack, grantable),
      });
      if (grantable) consentButton.el.dataset.modulepackConsentGrant = id;
      else consentButton.el.dataset.modulepackConsentRevoke = id;
      consentButtons.set(id, consentButton);
      listWidgets.push(consentButton);
      controls.append(consentButton.el);
    } else {
      const toggle = createToggle({
        label: '',
        ariaLabel: `${name}: ${t('settings.modulepacks.toggleAria')}`,
        checked: enabled,
        disabled: true,
        className: 'modulepack-toggle',
      });
      toggle.el.dataset.modulepackToggle = id;
      toggles.set(id, toggle);
      listWidgets.push(toggle);
      controls.append(toggle.el);
      controls.append(
        h('div', 'modulepack-invalid-hint', t('settings.modulepacks.invalidCannotToggle')),
      );
    }

    if (
      manifest !== undefined &&
      (pack.permissions.includes('storage') || pack.permissions.includes('secrets'))
    ) {
      const deleteDataButton = createButton({
        label: t('settings.modulepacks.deleteData'),
        className: 'modulepack-delete-data',
        onClick: () => deletePackData(pack),
      });
      deleteDataButton.el.dataset.modulepackDeleteData = id;
      deleteDataButtons.set(id, deleteDataButton);
      listWidgets.push(deleteDataButton);
      controls.append(deleteDataButton.el);
    }

    if (manifest?.id !== 'builtin') {
      const uninstallButton = createButton({
        label: t('settings.modulepacks.uninstall'),
        className: 'modulepack-uninstall',
        onClick: () => uninstallPack(pack),
      });
      uninstallButton.el.dataset.modulepackUninstall = id;
      uninstallButtons.set(id, uninstallButton);
      listWidgets.push(uninstallButton);
      controls.append(uninstallButton.el);
    }

    // Secrets section (M4a-1): declared secrets with destination hosts,
    // presence status and write-only password input. Shown whenever the
    // manifest declares secrets; inputs stay disabled until the pack is
    // enabled and fully consented (main enforces the same rule), and when
    // encryption is unavailable at all. Plaintext-equivalent storage is
    // allowed with a warning (D5). The clear button only needs a
    // valid pack declaring the secret, so deletion works while disabled
    // or unconsented.
    let secretsEl: HTMLElement | null = null;
    if (manifest !== undefined && (manifest.secrets?.length ?? 0) > 0) {
      const eligible =
        pack.status === 'ok' &&
        enabled &&
        consent === 'granted' &&
        pack.permissions.includes('secrets');
      secretsEl = h('div', 'modulepack-secrets');
      secretsEl.dataset.modulepackSecrets = id;
      secretsEl.append(h('div', 'modulepack-secrets-title', t('settings.modulepacks.secrets')));
      const note = h('div', 'modulepack-secrets-note');
      note.dataset.modulepackSecretsNote = id;
      if (!eligible) {
        note.textContent = t('settings.modulepacks.secretsConsentRequired');
      } else {
        note.hidden = true;
      }
      secretsEl.append(note);
      // Filled in by setSecretProtection once main reports the state;
      // hidden until then so no protection is claimed sight unseen.
      const protectionNote = h('div', 'modulepack-secrets-protection');
      protectionNote.hidden = true;
      protectionNote.dataset.modulepackSecretsProtection = id;
      const section: SecretSectionState = {
        eligible,
        clearable: pack.status === 'ok',
        unavailable: false,
        plaintext: false,
        note,
        protectionNote,
        rows: new Map(),
      };
      secretSections.set(id, section);
      for (const secret of manifest.secrets ?? []) {
        const secretRow = h('div', 'modulepack-secret-row');
        secretRow.dataset.modulepackSecret = secret.id;
        const label = h('div', 'modulepack-secret-label', secret.label[lang]);
        const hosts = h(
          'div',
          'modulepack-secret-hosts',
          `${t('settings.modulepacks.secretsHosts')}: ${secret.hosts.join(', ')}`,
        );
        hosts.dataset.modulepackSecretHosts = secret.id;
        const status = h('span', 'modulepack-secret-status', '—');
        status.dataset.modulepackSecretStatus = secret.id;
        const input = createTextField({
          type: 'password',
          placeholder: t('settings.modulepacks.secretsPlaceholder'),
          ariaLabel: `${secret.label[lang]}: ${t('settings.modulepacks.secrets')}`,
          className: 'modulepack-secret-input',
          disabled: !eligible,
          onSubmit: () => {
            const rowControls = section.rows.get(secret.id);
            if (rowControls) void saveSecret(id, secret.id, section, rowControls);
          },
        });
        input.el.dataset.modulepackSecretInput = secret.id;
        const save = createButton({
          label: t('settings.modulepacks.secretsSave'),
          className: 'modulepack-secret-save',
          disabled: !eligible,
          onClick: () => {
            const rowControls = section.rows.get(secret.id);
            if (rowControls) void saveSecret(id, secret.id, section, rowControls);
          },
        });
        save.el.dataset.modulepackSecretSave = secret.id;
        const clear = createButton({
          label: t('settings.modulepacks.secretsClear'),
          className: 'modulepack-secret-clear',
          disabled: pack.status !== 'ok',
          onClick: () => {
            const rowControls = section.rows.get(secret.id);
            if (rowControls) void clearSecret(id, secret.id, section, rowControls);
          },
        });
        clear.el.dataset.modulepackSecretClear = secret.id;
        section.rows.set(secret.id, { input, save, clear, status });
        listWidgets.push(input, save, clear);
        const controlsRow = h('div', 'modulepack-secret-controls');
        controlsRow.append(input.el, save.el, clear.el);
        secretRow.append(label, hosts, status, controlsRow);
        secretsEl.append(secretRow);
      }
      secretsEl.append(protectionNote);
      if (eligible) {
        void loadSecretStatus(id, section, renderGeneration);
      }
    }

    // Per-module permission table (M4b): shown whenever the pack declares
    // permissions, so the narrowing (or inheritance) is visible without
    // opening the consent dialog.
    const permissionTableEl =
      manifest !== undefined
        ? createModulePermissionTable(
            pack.permissions,
            manifest.modules.map((mod) => ({
              id: mod.id,
              title: mod.title[lang],
              permissions: mod.permissions ?? null,
              cap: pack.moduleGrants?.[mod.id],
            })),
            consent === 'granted'
              ? {
                  onToggle: (moduleId, cap) => {
                    void changeModulePermissions(id, moduleId, cap);
                  },
                }
              : {},
          )
        : null;

    const warningCount = pack.warnings.length;
    row.append(info, controls);
    rows.set(id, item);

    if (pack.errors.length > 0 || warningCount > 0) {
      const details = h('div', 'modulepack-details');
      details.dataset.modulepackDetails = id;
      details.hidden = true;
      if (pack.errors.length > 0) {
        details.append(h('div', 'modulepack-details-title', t('settings.modulepacks.errors')));
        const errorList = h('ul', 'modulepack-error-list');
        for (const error of pack.errors) errorList.append(errorItem(error));
        details.append(errorList);
      }
      if (warningCount > 0) {
        details.append(h('div', 'modulepack-details-title', t('settings.modulepacks.warnings')));
        const warningList = h('ul', 'modulepack-warning-list');
        for (const warning of pack.warnings) {
          warningList.append(h('li', 'modulepack-warning', warning));
        }
        details.append(warningList);
      }
      const total = pack.errors.length + warningCount;
      const detailsButton = createButton({
        label: `${t('settings.modulepacks.detailsShow')} (${total})`,
        className: 'modulepack-details-button',
        onClick: () => {
          const open = details.hidden;
          details.hidden = !open;
          detailsButton.el.setAttribute('aria-expanded', String(open));
          detailsButton.setLabel(
            open
              ? `${t('settings.modulepacks.detailsHide')} (${total})`
              : `${t('settings.modulepacks.detailsShow')} (${total})`,
          );
        },
      });
      detailsButton.el.dataset.modulepackDetailsToggle = id;
      detailsButton.el.setAttribute('aria-expanded', 'false');
      listWidgets.push(detailsButton);
      controls.append(detailsButton.el);
      item.append(row);
      if (permissionTableEl !== null) item.append(permissionTableEl);
      if (secretsEl !== null) item.append(secretsEl);
      item.append(details);
    } else {
      item.append(row);
      if (permissionTableEl !== null) item.append(permissionTableEl);
      if (secretsEl !== null) item.append(secretsEl);
    }
    list.append(item);
  }

  function renderScan(next: ModulePackScanResult): void {
    scan = next;
    clearList();
    initialEnabled.clear();
    localEnabled.clear();
    initialConsent.clear();
    localConsent.clear();
    for (const pack of next.packs) {
      const id = packKey(pack);
      initialEnabled.set(id, pack.enabled);
      localEnabled.set(id, pack.enabled);
      initialConsent.set(id, pack.consent);
      localConsent.set(id, pack.consent);
    }
    appendBuiltinRow();
    if (next.packs.length === 0) {
      const empty = h('div', 'dlg-empty modulepacks-empty', t('settings.modulepacks.empty'));
      empty.dataset.modulepacksEmpty = 'true';
      list.append(empty);
    } else {
      for (const pack of next.packs) appendPack(pack);
    }
    const diagnostics = [...next.warnings, ...getModulePackKeymapDiagnostics()];
    if (diagnostics.length > 0) {
      warningsBox.append(
        h('div', 'modulepack-details-title', t('settings.modulepacks.diagnostics')),
      );
      const warningList = h('ul', 'modulepacks-scan-warning-list');
      for (const warning of diagnostics) {
        warningList.append(h('li', 'modulepacks-scan-warning', warning));
      }
      warningsBox.append(warningList);
    }
    updateRestartNotice();
    syncBusyControls();
  }

  async function reloadPacks(initial: boolean, preserveMessage = false): Promise<void> {
    if (loading || disposed) return;
    loading = true;
    syncBusyControls();
    if (initial) {
      list.append(h('div', 'dlg-empty modulepacks-loading', t('settings.modulepacks.loading')));
    }
    try {
      const next = await host.listModulePacks();
      if (disposed) return;
      if (
        typeof next !== 'object' ||
        next === null ||
        !Array.isArray(next.packs) ||
        !Array.isArray(next.warnings)
      ) {
        throw new Error('invalid module pack response');
      }
      setModulePackCatalog(next.packs);
      renderScan(next);
      if (!initial && !preserveMessage) {
        showMessage(t('settings.modulepacks.reloadNote'), false);
      }
    } catch (error) {
      if (disposed) return;
      if (initial && scan === null) clearList();
      showMessage(
        `${t('settings.modulepacks.loadFailed')}: ${error instanceof Error ? error.message : String(error)}`,
        true,
      );
    } finally {
      loading = false;
      if (!disposed) syncBusyControls();
    }
  }

  void reloadPacks(true);

  return {
    el,
    dispose(): void {
      disposed = true;
      restartButton?.destroy();
      restartButton = null;
      clearList();
      importArchiveButton.destroy();
      importFolderButton.destroy();
      reloadButton.destroy();
      openFolder.destroy();
      el.remove();
    },
  };
}
