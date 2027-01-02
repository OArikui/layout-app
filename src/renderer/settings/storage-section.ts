// Storage section of the Settings dialog (moved from the T13 dialog without behavior
// changes). It owns its widgets and is disposed when the user switches category.
import type { HostAPI } from '../../shared/host';
import type {
  StorageCategory,
  StorageChangeRequest,
  StorageChangeResult,
  StorageConflict,
  StorageInfo,
  StorageMoveMode,
  StoragePreview,
  StorageSource,
} from '../../shared/storage';
import { STORAGE_CATEGORIES } from '../../shared/storage';
import { t } from '../i18n';
import { createButton } from '../ui/button';
import type { ButtonWidget } from '../ui/button';
import { createTextField } from '../ui/text-field';
import type { TextFieldWidget } from '../ui/text-field';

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

export function joinDisplayPath(base: string, category: string): string {
  const trimmed = base.replace(/[\\/]+$/, '');
  const sep = trimmed.includes('\\') ? '\\' : '/';
  return `${trimmed}${sep}${category}`;
}

function categoryLabel(category: StorageCategory): string {
  switch (category) {
    case 'layouts':
      return t('settings.storage.layouts');
    case 'presets':
      return t('settings.storage.presets');
    case 'themes':
      return t('settings.storage.themes');
    case 'keymap':
      return t('settings.storage.keymap');
    case 'settings':
      return t('settings.storage.settings');
    case 'logs':
      return t('settings.storage.logs');
    case 'modulepacks':
      return t('settings.storage.modulepacks');
  }
}

function sourceLabel(source: StorageSource): string {
  switch (source) {
    case 'env':
      return t('settings.storage.source.env');
    case 'argv':
      return t('settings.storage.source.argv');
    case 'location':
      return t('settings.storage.source.location');
    case 'portable':
      return t('settings.storage.source.portable');
    case 'default':
      return t('settings.storage.source.default');
  }
}

interface CategoryRow {
  category: StorageCategory;
  override: string | null;
  input: TextFieldWidget;
  source: HTMLElement;
  reset: ButtonWidget;
  browse: ButtonWidget;
  open: ButtonWidget;
}

export interface StorageSection {
  el: HTMLElement;
  dispose(): void;
}

export interface StorageSectionOptions {
  /** Escape in a path field closes the whole Settings dialog. */
  onCancel: () => void;
}

/** Renders the T13 storage editor into its own element. */
export function createStorageSection(
  host: HostAPI,
  options: StorageSectionOptions,
): StorageSection {
  const el = h('div', 'settings-storage');
  el.append(h('div', 'settings-section-title', t('settings.storage')));
  const body = h('div', 'dlg-storage');
  const notice = h('div', 'dlg-notice');
  const message = h('div', 'dlg-msg');
  const actions = h('div', 'dlg-actions');
  const footer = h('div', 'dlg-footer');
  const locationLine = h('div', 'dlg-path');
  footer.append(locationLine, actions);
  el.append(body, notice, message, footer);

  const owned: Array<{ destroy: () => void }> = [];
  // Buttons rebuilt per render/step; destroyed before the next rebuild so listeners do not pile up.
  const actionWidgets: ButtonWidget[] = [];
  let restartButton: ButtonWidget | null = null;
  let disposed = false;
  let info: StorageInfo | null = null;
  let rows: CategoryRow[] = [];
  let baseInput: TextFieldWidget | null = null;
  let baseEditable = false;
  let baseCleared = false;

  const applyButton = createButton({
    label: t('settings.storage.apply'),
    variant: 'primary',
    onClick: () => void onApply(),
  });
  owned.push(applyButton);
  actions.append(applyButton.el);

  function clearRows(): void {
    for (const row of rows) {
      row.input.destroy();
      row.browse.destroy();
      row.reset.destroy();
      row.open.destroy();
    }
    rows = [];
    for (const child of [...body.children]) child.remove();
    baseInput?.destroy();
    baseInput = null;
  }

  function readOnlyForCategory(category: StorageCategory): boolean {
    if (!info) return true;
    return (
      info.baseSource === 'env' ||
      info.baseSource === 'argv' ||
      info.categories[category].source === 'env' ||
      info.categories[category].source === 'argv'
    );
  }

  function refreshInheritedRows(): void {
    if (!baseInput || !info) return;
    const base = baseInput.getValue();
    const nextSource: StorageSource = baseCleared
      ? info.baseSource
      : base.trim() === info.base
        ? info.baseSource
        : 'location';
    for (const row of rows) {
      if (row.override !== null) continue;
      row.input.setValue(joinDisplayPath(base, row.category));
      row.source.textContent = sourceLabel(nextSource);
      row.source.className = `storage-source storage-source--${nextSource}`;
      const readOnly = readOnlyForCategory(row.category);
      row.input.input.readOnly = readOnly;
    }
  }

  function addPathRow(
    label: string,
    value: string,
    readOnly: boolean,
    source: StorageSource,
    onBrowse: () => void,
    onReset: (() => void) | null,
    onOpen: () => void,
    onInput?: () => void,
  ): {
    input: TextFieldWidget;
    source: HTMLElement;
    reset: ButtonWidget;
    browse: ButtonWidget;
    open: ButtonWidget;
    override: string | null;
  } {
    const row = h('div', 'storage-row');
    row.append(h('div', 'storage-label', label));
    const input = createTextField({
      value,
      ariaLabel: label,
      className: 'storage-path',
      onCancel: options.onCancel,
      ...(onInput ? { onInput: () => onInput() } : {}),
    });
    input.input.readOnly = readOnly;
    const badge = h('span', `storage-source storage-source--${source}`, sourceLabel(source));
    const browse = createButton({
      label: t('settings.storage.browse'),
      onClick: onBrowse,
      disabled: readOnly,
    });
    const reset = createButton({
      label: t('settings.storage.reset'),
      onClick: () => onReset?.(),
      disabled: readOnly || onReset === null,
    });
    const open = createButton({ label: t('settings.storage.open'), onClick: onOpen });
    owned.push(input, browse, reset, open);
    row.append(input.el, badge, browse.el, reset.el, open.el);
    body.append(row);
    return { input, source: badge, reset, browse, open, override: null };
  }

  function render(nextInfo: StorageInfo): void {
    if (disposed) return;
    clearActions();
    clearRows();
    message.classList.remove('is-error');
    message.textContent = '';
    info = nextInfo;
    baseCleared = false;
    locationLine.textContent = `${t('settings.storage.locationFile')}: ${nextInfo.locationPath}`;

    if (host.kind === 'browser') {
      body.append(h('div', 'dlg-empty', t('settings.storage.browserUnsupported')));
      applyButton.setDisabled(true);
    }

    baseEditable = nextInfo.baseSource !== 'env' && nextInfo.baseSource !== 'argv';
    const baseReadOnly = !baseEditable;
    const baseRow = addPathRow(
      t('settings.storage.base'),
      nextInfo.base,
      baseReadOnly,
      nextInfo.baseSource,
      () => {
        void host.pickFolder(baseInput?.getValue() ?? nextInfo.base).then((picked) => {
          if (!picked || !baseInput) return;
          baseCleared = false;
          baseInput.setValue(picked);
          refreshInheritedRows();
        });
      },
      nextInfo.baseSource === 'location'
        ? () => {
            if (!baseInput) return;
            baseCleared = true;
            baseInput.setValue(nextInfo.defaultBase);
            refreshInheritedRows();
          }
        : null,
      () => void host.openFolder(baseInput?.getValue() ?? nextInfo.base),
      () => {
        baseCleared = false;
        refreshInheritedRows();
      },
    );
    baseInput = baseRow.input;
    baseInput.input.readOnly = baseReadOnly;
    baseRow.reset.setDisabled(baseReadOnly || nextInfo.baseSource !== 'location');
    baseInput.el.parentElement?.setAttribute('data-storage-base', 'true');

    const readOnlyReason =
      nextInfo.baseSource === 'env'
        ? t('settings.storage.readOnly.env')
        : nextInfo.baseSource === 'argv'
          ? t('settings.storage.readOnly.argv')
          : null;
    if (readOnlyReason) body.append(h('div', 'storage-hint', readOnlyReason));

    for (const category of STORAGE_CATEGORIES) {
      const current = nextInfo.categories[category];
      const readOnly = readOnlyForCategory(category);
      const row = Object.assign(
        addPathRow(
          categoryLabel(category),
          current.path,
          readOnly,
          current.source,
          () => {
            void host.pickFolder(row.input.getValue()).then((picked) => {
              if (!picked) return;
              row.override = picked;
              row.input.setValue(picked);
              row.source.textContent = sourceLabel('location');
              row.source.className = 'storage-source storage-source--location';
              row.reset.setDisabled(false);
            });
          },
          () => {
            if (!info || !baseInput) return;
            row.override = null;
            row.input.setValue(joinDisplayPath(baseInput.getValue(), category));
            row.source.textContent = sourceLabel(info.baseSource);
            row.source.className = `storage-source storage-source--${info.baseSource}`;
            row.reset.setDisabled(true);
          },
          () => void host.openFolder(row.input.getValue()),
          () => {
            if (readOnly) return;
            row.override = row.input.getValue();
            row.source.textContent = sourceLabel('location');
            row.source.className = 'storage-source storage-source--location';
            row.reset.setDisabled(false);
          },
        ),
        { category },
      );
      row.override = current.override;
      row.reset.setDisabled(readOnly || current.override === null);
      row.input.el.parentElement?.setAttribute('data-storage-category', category);
      rows.push(row);
    }

    if (nextInfo.placementRisk) {
      const risk = h('div', 'storage-warnings');
      risk.append(
        h('div', 'storage-warning', t('settings.storage.riskCurrent')),
        h('div', 'storage-warning', t('settings.storage.riskBody')),
        ...nextInfo.placementRisk.paths.map((path) => h('div', 'storage-warning', path)),
      );
      body.append(risk);
    }
    body.append(h('div', 'storage-hint', t('settings.storage.pathHint')));
    if (nextInfo.warnings.length > 0) {
      const list = h('div', 'storage-warnings');
      for (const warning of nextInfo.warnings) list.append(h('div', 'storage-warning', warning));
      body.append(list);
    }

    notification(nextInfo.restartRequired);
    if (host.kind === 'browser') applyButton.setDisabled(true);

    const firstInput = baseEditable ? baseInput : rows[0]?.input;
    firstInput?.focus();
  }

  function notification(showRestart: boolean): void {
    notice.textContent = '';
    restartButton?.destroy();
    restartButton = null;
    if (!showRestart) return;
    notice.append(h('span', 'dlg-notice-text', t('settings.storage.restartRequired')));
    const restart = createButton({
      label: t('settings.storage.restartNow'),
      variant: 'primary',
      onClick: () => void host.restart(),
    });
    restartButton = restart;
    owned.push(restart);
    notice.append(restart.el);
  }

  function showError(text: string): void {
    message.textContent = text;
    message.classList.add('is-error');
  }

  function clearActions(): void {
    for (const widget of actionWidgets) widget.destroy();
    actionWidgets.length = 0;
    for (const child of [...actions.children]) child.remove();
    actions.append(applyButton.el);
  }

  function conflictList(conflicts: StorageConflict[]): HTMLElement {
    const list = h('div', 'dlg-conflicts');
    for (const conflict of conflicts) {
      list.append(
        h('div', 'dlg-conflict', `${categoryLabel(conflict.category)} / ${conflict.name}`),
      );
    }
    return list;
  }

  function askOverwrite(
    request: StorageChangeRequest,
    preview: StoragePreview,
    acknowledgeRisk: boolean,
  ): void {
    clearActions();
    message.textContent = t('settings.storage.conflictTitle');
    message.classList.add('is-error');
    body.append(conflictList(preview.conflicts));
    const cancel = createButton({
      label: t('settings.storage.cancel'),
      onClick: () => {
        if (info) render(info);
      },
    });
    const overwrite = createButton({
      label: t('settings.storage.overwrite'),
      variant: 'danger',
      onClick: () => void askMove(request, true, acknowledgeRisk),
    });
    actionWidgets.push(cancel, overwrite);
    actions.append(cancel.el, overwrite.el);
  }

  function askMove(
    request: StorageChangeRequest,
    overwrite: boolean,
    acknowledgeRisk: boolean,
  ): void {
    clearActions();
    message.textContent = t('settings.storage.moveTitle');
    message.classList.remove('is-error');
    const cancel = createButton({
      label: t('settings.storage.cancel'),
      onClick: () => {
        if (info) render(info);
      },
    });
    const move = createButton({
      label: t('settings.storage.move'),
      variant: 'primary',
      onClick: () => void commit(request, 'move', overwrite, acknowledgeRisk),
    });
    const copy = createButton({
      label: t('settings.storage.copy'),
      onClick: () => void commit(request, 'copy', overwrite, acknowledgeRisk),
    });
    const none = createButton({
      label: t('settings.storage.dontMove'),
      onClick: () => void commit(request, 'none', overwrite, acknowledgeRisk),
    });
    actionWidgets.push(cancel, move, copy, none);
    actions.append(cancel.el, move.el, copy.el, none.el);
  }

  function askRisk(request: StorageChangeRequest, preview: StoragePreview): void {
    clearActions();
    message.textContent = t('settings.storage.riskTitle');
    message.classList.add('is-error');
    const detail = h('div', 'dlg-conflicts');
    detail.append(h('div', 'dlg-conflict', t('settings.storage.riskBody')));
    for (const path of preview.placementRisk?.paths ?? []) {
      detail.append(h('div', 'dlg-conflict', path));
    }
    body.append(detail);
    const resolve = createButton({
      label: t('settings.storage.riskResolve'),
      variant: 'primary',
      onClick: () => {
        if (info) render(info);
      },
    });
    const keep = createButton({
      label: t('settings.storage.riskKeep'),
      variant: 'danger',
      onClick: () => continueApply(request, preview, true),
    });
    actionWidgets.push(resolve, keep);
    actions.append(resolve.el, keep.el);
  }

  function continueApply(
    request: StorageChangeRequest,
    preview: StoragePreview,
    acknowledgeRisk: boolean,
  ): void {
    if (preview.conflicts.length > 0) {
      askOverwrite(request, preview, acknowledgeRisk);
      return;
    }
    if (preview.files > 0 && preview.changes.length > 0) {
      askMove(request, false, acknowledgeRisk);
      return;
    }
    void commit(request, 'none', false, acknowledgeRisk);
  }

  async function commit(
    request: StorageChangeRequest,
    move: StorageMoveMode,
    overwrite: boolean,
    acknowledgeRisk: boolean,
  ): Promise<void> {
    const result: StorageChangeResult = await host.setStorage(request, {
      move,
      overwrite,
      acknowledgeRisk,
    });
    if (disposed) return;
    if (!result.ok) {
      if (result.conflicts.length > 0 && !overwrite) {
        await onApply();
        return;
      }
      showError(result.error ?? t('settings.storage.failed'));
      return;
    }
    message.classList.remove('is-error');
    message.textContent = t('settings.storage.applied');
    render(result.info);
    message.textContent = t('settings.storage.applied');
  }

  async function onApply(): Promise<void> {
    if (!info || host.kind === 'browser') return;
    message.classList.remove('is-error');
    const request: StorageChangeRequest = {};

    if (baseEditable && baseInput) {
      if (baseCleared) {
        request.base = null;
      } else {
        const value = baseInput.getValue().trim();
        if (value !== info.base) request.base = value;
      }
    }

    const overrides: Partial<Record<StorageCategory, string | null>> = {};
    let overrideChanged = false;
    for (const row of rows) {
      const initial = info.categories[row.category].override;
      const current = row.override === null ? null : row.input.getValue().trim();
      if (current !== initial) {
        overrides[row.category] = current;
        overrideChanged = true;
      }
    }
    if (overrideChanged) request.overrides = overrides;

    if (request.base === undefined && request.overrides === undefined) {
      message.textContent = t('settings.storage.noChanges');
      return;
    }

    const preview = await host.previewStorage(request);
    if (disposed) return;
    if (!preview.ok) {
      showError(preview.error ?? t('settings.storage.error.invalid'));
      return;
    }
    const risk = preview.placementRisk;
    const currentPaths = new Set(info.placementRisk?.paths ?? []);
    const isNewRisk =
      risk !== null &&
      !risk.acknowledged &&
      (risk.paths.length !== currentPaths.size ||
        risk.paths.some((path) => !currentPaths.has(path)));
    if (isNewRisk) {
      askRisk(request, preview);
      return;
    }
    continueApply(request, preview, false);
  }

  void host
    .storageInfo()
    .then((next) => render(next))
    .catch((err: unknown) => {
      showError(err instanceof Error ? err.message : t('settings.storage.failed'));
    });

  return {
    el,
    dispose(): void {
      disposed = true;
      restartButton?.destroy();
      restartButton = null;
      for (const widget of actionWidgets) widget.destroy();
      actionWidgets.length = 0;
      for (const widget of owned) widget.destroy();
    },
  };
}
