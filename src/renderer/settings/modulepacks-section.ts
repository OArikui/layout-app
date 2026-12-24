// Module packs settings pane (M2b): list scanned packs, inspect diagnostics and
// toggle enable/disable. Toggling only writes `modulepack.state`; pack code is
// never loaded and changes take effect after restart.
import type { HostAPI } from '../../shared/host';
import type {
  ModulePackLoadResult,
  ModulePackScanResult,
  ModulePackSetEnabledErrorReason,
  ModulePackSetEnabledResult,
} from '../../shared/modulepack-loader';
import { getLang, t } from '../i18n';
import type { Lang } from '../layout/types';
import { setModulePackCatalog } from '../modulepack-status';
import { createButton } from '../ui/button';
import type { ButtonWidget } from '../ui/button';
import { createToggle } from '../ui/toggle';
import type { ToggleWidget } from '../ui/toggle';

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

function reasonText(reason: ModulePackSetEnabledErrorReason): string {
  return t(`settings.modulepacks.reason.${reason}`);
}

export function createModulePacksSection(host: HostAPI): ModulePacksSection {
  const el = h('div', 'settings-modulepacks');
  el.dataset.modulepacksSection = 'true';

  const header = h('div', 'settings-pane-head');
  header.append(h('div', 'settings-section-title', t('settings.modulepacks')));
  const reloadButton = createButton({
    label: t('settings.modulepacks.reload'),
    className: 'modulepacks-reload',
    onClick: () => void reloadPacks(false),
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
  header.append(reloadButton.el, openFolder.el);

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
  const listWidgets: Array<{ destroy(): void }> = [];
  const toggles = new Map<string, ToggleWidget>();
  const badges = new Map<string, HTMLElement>();
  const rows = new Map<string, HTMLElement>();
  let restartButton: ButtonWidget | null = null;

  openFolder.el.disabled = host.kind === 'browser';

  function showMessage(text: string, isError: boolean): void {
    message.textContent = text;
    message.classList.toggle('is-error', isError);
  }

  function destroyListWidgets(): void {
    for (const widget of listWidgets) widget.destroy();
    listWidgets.length = 0;
    toggles.clear();
    badges.clear();
    rows.clear();
  }

  function clearList(): void {
    destroyListWidgets();
    list.textContent = '';
    warningsBox.textContent = '';
  }

  function hasPending(): boolean {
    for (const [id, enabled] of localEnabled) {
      if (initialEnabled.get(id) !== enabled) return true;
    }
    return false;
  }

  function updateRestartNotice(): void {
    notice.textContent = '';
    restartButton?.destroy();
    restartButton = null;
    if (!hasPending()) return;
    notice.append(h('span', 'dlg-notice-text', t('settings.modulepacks.restartRequired')));
    const restart = createButton({
      label: t('settings.modulepacks.restartNow'),
      variant: 'primary',
      onClick: () => void host.restart(),
    });
    restartButton = restart;
    notice.append(restart.el);
  }

  function updateRowState(packId: string, enabled: boolean): void {
    const row = rows.get(packId);
    if (row) row.dataset.modulepackEnabled = String(enabled);
    const badge = badges.get(packId);
    if (!badge) return;
    badge.textContent = enabled
      ? t('settings.modulepacks.status.enabled')
      : t('settings.modulepacks.status.disabled');
    badge.className = `settings-badge modulepack-badge ${
      enabled ? 'modulepack-badge--enabled' : 'modulepack-badge--disabled'
    }`;
  }

  async function togglePack(pack: ModulePackLoadResult, next: boolean): Promise<void> {
    if (disposed) return;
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
      if (toggle) toggle.el.disabled = false;
      updateRestartNotice();
      return;
    }
    localEnabled.set(id, previous);
    if (toggle) {
      toggle.setChecked(previous);
      toggle.el.disabled = false;
    }
    updateRowState(id, previous);
    showMessage(reasonText(result.reason), true);
    updateRestartNotice();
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
    const manifest = pack.manifest;
    const name = manifest ? manifest.name[lang] : pack.dirName;
    const item = h('div', 'modulepack-item');
    item.dataset.modulepackId = id;
    item.dataset.dirName = pack.dirName;
    item.dataset.modulepackStatus = pack.status;
    item.dataset.modulepackEnabled = String(enabled);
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
      listWidgets.push(toggle);
      controls.append(toggle.el);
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
      item.append(row, details);
    } else {
      item.append(row);
    }
    list.append(item);
  }

  function renderScan(next: ModulePackScanResult): void {
    scan = next;
    clearList();
    initialEnabled.clear();
    localEnabled.clear();
    for (const pack of next.packs) {
      const id = packKey(pack);
      initialEnabled.set(id, pack.enabled);
      localEnabled.set(id, pack.enabled);
    }
    appendBuiltinRow();
    if (next.packs.length === 0) {
      const empty = h('div', 'dlg-empty modulepacks-empty', t('settings.modulepacks.empty'));
      empty.dataset.modulepacksEmpty = 'true';
      list.append(empty);
    } else {
      for (const pack of next.packs) appendPack(pack);
    }
    if (next.warnings.length > 0) {
      warningsBox.append(
        h('div', 'modulepack-details-title', t('settings.modulepacks.diagnostics')),
      );
      const warningList = h('ul', 'modulepacks-scan-warning-list');
      for (const warning of next.warnings) {
        warningList.append(h('li', 'modulepacks-scan-warning', warning));
      }
      warningsBox.append(warningList);
    }
    updateRestartNotice();
  }

  async function reloadPacks(initial: boolean): Promise<void> {
    if (loading || disposed) return;
    loading = true;
    reloadButton.setDisabled(true);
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
      if (!initial) showMessage(t('settings.modulepacks.reloadNote'), false);
    } catch (error) {
      if (disposed) return;
      if (initial && scan === null) clearList();
      showMessage(
        `${t('settings.modulepacks.loadFailed')}: ${error instanceof Error ? error.message : String(error)}`,
        true,
      );
    } finally {
      loading = false;
      if (!disposed) reloadButton.setDisabled(false);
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
      reloadButton.destroy();
      openFolder.destroy();
      el.remove();
    },
  };
}
