// Settings dialog (T12): category rail on the left, schema-rendered fields on the right.
// The Storage pane is the T13 behavior moved into this shell. All widgets are the project's
// own T07b widgets; nothing here uses native selects or OS dialogs.
import type { HostAPI } from '../../shared/host';
import {
  isResourceKey,
  readResourceValues,
  resourceSettingUpdates,
} from '../../shared/resources';
import { editorRef, getEditor, listEditors } from '../editors';
import { dicts, getLang, setLang, t } from '../i18n';
import type { Key } from '../i18n';
import type { Lang } from '../layout/types';
import type { Store } from '../layout/store';
import type { Binding, Keymap } from '../keymap';
import { normalizeCombo } from '../keymap';
import { listThemeNames } from '../theme/theme';
import { createButton } from '../ui/button';
import { showConfirm } from '../ui/confirm';
import { createDropdown } from '../ui/dropdown';
import { captureFocusArea, isElementVisible, restoreFocus } from '../ui/focus-restore';
import { createTextField } from '../ui/text-field';
import type { TextFieldWidget } from '../ui/text-field';
import { createToggle } from '../ui/toggle';
import { buildAppSections, LANGUAGE_KEY } from './app-sections';
import { isValidFontFamily } from './apply';
import { createResourceMonitor } from './resources-monitor';
import { coerce, isModified, matches } from './schema';
import type { SettingField, SettingSection } from './schema';
import { createModulePacksSection } from './modulepacks-section';
import type { ModulePacksSection } from './modulepacks-section';
import { createStorageSection, joinDisplayPath } from './storage-section';
import type { StorageSection } from './storage-section';
import type { SettingsStore } from './store';

export interface SettingsDialogDeps {
  settings: SettingsStore;
  layoutStore: Store;
  keymap: Keymap;
}

type CategoryKind = 'fields' | 'resources' | 'keymap' | 'storage' | 'modulepacks';

interface DialogCategory {
  id: string;
  title: Record<Lang, string>;
  kind: CategoryKind;
  sections: SettingSection[];
  editorId?: string;
}

interface NavItem {
  category: DialogCategory;
  el: HTMLButtonElement;
}

interface RowHandle {
  row: HTMLElement;
  modified(): boolean;
  reset(): void;
  refresh(): void;
}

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

function labelFor(key: Key): Record<Lang, string> {
  return { ja: dicts.ja[key], en: dicts.en[key] };
}

let openDialog: HTMLElement | null = null;
let previousFocus: HTMLElement | null = null;
let previousArea: HTMLElement | null = null;
let disposeDialog: (() => void) | null = null;
let lastCategoryId: string | null = null;
let titleCounter = 0;

export function closeSettingsDialog(): void {
  if (!openDialog) return;
  const dispose = disposeDialog;
  disposeDialog = null;
  dispose?.();
  openDialog.remove();
  openDialog = null;
  restoreFocus(previousFocus, { area: previousArea, root: document.getElementById('screen') });
  previousFocus = null;
  previousArea = null;
}

export async function showSettingsDialog(host: HostAPI, deps: SettingsDialogDeps): Promise<void> {
  if (openDialog) {
    openDialog.querySelector<HTMLInputElement>('[data-settings-search] input')?.focus();
    return;
  }
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  previousArea = captureFocusArea(previousFocus);

  const appSections = buildAppSections(await listThemeNames(host));
  const categories: DialogCategory[] = appSections.map((section) => ({
    id: section.id,
    title: section.title,
    kind: section.id === 'resources' ? 'resources' : 'fields',
    sections: [section],
  }));
  categories.push({ id: 'keymap', title: labelFor('settings.keymap'), kind: 'keymap', sections: [] });
  categories.push({ id: 'storage', title: labelFor('settings.storage'), kind: 'storage', sections: [] });
  categories.push({
    id: 'modulepacks',
    title: labelFor('settings.modulepacks'),
    kind: 'modulepacks',
    sections: [],
  });
  for (const def of listEditors()) {
    if (!def.settings || def.settings.length === 0) continue;
    const editorKey = editorRef(def);
    categories.push({
      id: `editor:${editorKey}`,
      title: def.title,
      kind: 'fields',
      sections: def.settings,
      editorId: editorKey,
    });
  }

  let dialogClosed = false;
  let selectedId =
    lastCategoryId && categories.some((category) => category.id === lastCategoryId)
      ? lastCategoryId
      : (categories[0]?.id ?? 'general');
  let query = '';
  let storageSection: StorageSection | null = null;
  let modulepacksSection: ModulePacksSection | null = null;
  const paneWidgets: Array<{ destroy: () => void }> = [];
  const navItems: NavItem[] = [];
  // Rows of the Resources pane have to reflect preset expansion (one change writes
  // several settings, so every visible row is refreshed).
  const resourceRefreshers = new Map<string, () => void>();

  const titleId = `settings-title-${(titleCounter += 1)}`;
  const box = h('div', 'dlg dlg-settings');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', titleId);

  const backdrop = h('div', 'dlg-backdrop');
  backdrop.dataset.settingsDialog = 'true';
  backdrop.append(box);
  backdrop.addEventListener('pointerdown', (e) => {
    if (e.target === backdrop) closeSettingsDialog();
  });

  // Escape closes Settings, listened for on document (capture) rather
  // than on the dialog box: when focus is lost to <body> (the focused
  // control was removed/disabled), a box listener would never fire.
  // A modal stacked over Settings (confirm / consent / import dialogs,
  // all `.dlg-backdrop`) owns Escape first, and text fields keep their
  // own Escape handling (revert / onCancel).
  const onEscapeKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || e.isComposing || dialogClosed) return;
    const target = e.target;
    const inField =
      target instanceof HTMLElement &&
      (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    if (inField) return;
    const inside = target instanceof Node && backdrop.contains(target);
    const focusLost = target === document.body || target === document.documentElement;
    if (!inside && !focusLost) return;
    const stacked = [...document.querySelectorAll('.dlg-backdrop')].some(
      (el) => el !== backdrop,
    );
    if (stacked) return;
    e.preventDefault();
    e.stopPropagation();
    closeSettingsDialog();
  };
  document.addEventListener('keydown', onEscapeKeyDown, true);

  const header = h('div', 'settings-header');
  const title = h('div', 'dlg-title', t('settings.title'));
  title.id = titleId;
  const search = createTextField({
    placeholder: t('settings.searchPlaceholder'),
    ariaLabel: t('settings.search'),
    className: 'settings-search',
    onCancel: () => closeSettingsDialog(),
    onInput: (value) => {
      query = value;
      renderPane();
    },
  });
  search.el.dataset.settingsSearch = 'true';
  header.append(title, search.el);

  const body = h('div', 'settings-body');
  const nav = h('div', 'settings-nav');
  nav.setAttribute('role', 'listbox');
  nav.setAttribute('aria-label', t('settings.categories'));
  nav.dataset.settingsNav = 'true';
  const pane = h('div', 'settings-pane');
  body.append(nav, pane);

  const footer = h('div', 'settings-footer');
  const closeBtn = createButton({ label: t('settings.close'), onClick: () => closeSettingsDialog() });
  footer.append(closeBtn.el);
  box.append(header, body, footer);

  const dialogWidgets: Array<{ destroy: () => void }> = [search, closeBtn];
  disposeDialog = () => {
    dialogClosed = true;
    document.removeEventListener('keydown', onEscapeKeyDown, true);
    destroyPane();
    for (const widget of dialogWidgets) widget.destroy();
  };

  for (const category of categories) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'settings-cat';
    el.dataset.categoryId = category.id;
    el.setAttribute('role', 'option');
    el.textContent = category.title[getLang()];
    el.tabIndex = -1;
    el.addEventListener('click', () => selectCategory(category.id, false));
    nav.append(el);
    navItems.push({ category, el });
  }

  function updateNav(): void {
    for (const item of navItems) {
      const active = item.category.id === selectedId;
      item.el.setAttribute('aria-selected', String(active));
      item.el.tabIndex = active ? 0 : -1;
      item.el.classList.toggle('is-active', active);
    }
  }

  function destroyPane(): void {
    storageSection?.dispose();
    storageSection = null;
    modulepacksSection?.dispose();
    modulepacksSection = null;
    for (const widget of paneWidgets) widget.destroy();
    paneWidgets.length = 0;
    resourceRefreshers.clear();
    pane.textContent = '';
  }

  function categoryById(id: string): DialogCategory | undefined {
    return categories.find((category) => category.id === id);
  }

  function currentValue(category: DialogCategory, field: SettingField): unknown {
    if (!category.editorId && field.key === LANGUAGE_KEY) return getLang();
    return category.editorId
      ? deps.settings.getEditor(category.editorId, field.key)
      : deps.settings.get(field.key);
  }

  function commitValue(category: DialogCategory, field: SettingField, raw: unknown): void {
    const value = coerce(field, raw);
    if (!category.editorId && field.key === LANGUAGE_KEY) {
      if (value !== 'ja' && value !== 'en') return;
      setLang(value);
      deps.layoutStore.setLang(value);
      refreshText();
      return;
    }
    if (category.editorId) {
      deps.settings.setEditor(category.editorId, field.key, value);
      return;
    }
    if (isResourceKey(field.key)) {
      // A preset expands to every resource value; editing one switches to custom.
      const current = readResourceValues((key) => deps.settings.get(key));
      const updates = resourceSettingUpdates(current, field.key, value);
      if (updates === null) return;
      for (const [key, next] of Object.entries(updates)) deps.settings.set(key, next);
      for (const refresh of resourceRefreshers.values()) refresh();
      return;
    }
    deps.settings.set(field.key, value);
  }

  function refreshText(): void {
    title.textContent = t('settings.title');
    nav.setAttribute('aria-label', t('settings.categories'));
    search.input.placeholder = t('settings.searchPlaceholder');
    search.input.setAttribute('aria-label', t('settings.search'));
    closeBtn.setLabel(t('settings.close'));
    for (const item of navItems) item.el.textContent = item.category.title[getLang()];
    updateNav();
    renderPane();
  }

  function selectCategory(id: string, focus: boolean): void {
    if (!categoryById(id)) return;
    selectedId = id;
    lastCategoryId = id;
    updateNav();
    renderPane();
    if (focus) navItems.find((item) => item.category.id === id)?.el.focus();
  }

  // Arrow-key navigation on the category rail (roving tabindex). Text entry keeps its own keys.
  nav.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const target = e.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
    ) {
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const index = navItems.findIndex((item) => item.category.id === selectedId);
    let next = index < 0 ? 0 : index;
    if (e.key === 'ArrowDown') next = (next + 1) % navItems.length;
    else if (e.key === 'ArrowUp') next = (next - 1 + navItems.length) % navItems.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = navItems.length - 1;
    const nextId = navItems[next]?.category.id;
    if (nextId) selectCategory(nextId, true);
  });

  /** One schema field: label/description on the left, control and reset on the right. */
  function fieldRow(category: DialogCategory, field: SettingField, sync: () => void): RowHandle {
    const lang = getLang();
    const row = h('div', 'settings-row');
    row.dataset.settingKey = field.key;
    const text = h('div', 'settings-text');
    text.append(h('div', 'settings-label', field.label[lang]));
    if (field.description) text.append(h('div', 'settings-desc', field.description[lang]));
    if (field.restartRequired) {
      // Read at startup only, so the dialog cannot apply it live.
      const restartRow = h('div', 'settings-restart');
      restartRow.append(
        h('span', 'settings-badge settings-badge--restart', t('settings.resources.restartRequired')),
      );
      const restart = createButton({
        label: t('settings.resources.restartNow'),
        className: 'settings-restart-button',
        onClick: () => void host.restart(),
      });
      paneWidgets.push(restart);
      restartRow.append(restart.el);
      text.append(restartRow);
    }

    const control = h('div', 'settings-control');
    let refresh = (): void => undefined;
    let refreshRow = (): void => undefined;
    let resetValue = (): void => undefined;

    const reset = createButton({
      label: '↺',
      variant: 'icon',
      className: 'settings-reset',
      ariaLabel: t('settings.resetField'),
      title: t('settings.resetField'),
      onClick: () => {
        resetValue();
        sync();
      },
    });
    paneWidgets.push(reset);

    const write = (value: unknown): void => {
      commitValue(category, field, value);
      refreshRow();
      sync();
    };

    switch (field.type) {
      case 'boolean': {
        const toggle = createToggle({
          label: '',
          ariaLabel: field.label[lang],
          checked: currentValue(category, field) === true,
          onChange: (checked) => write(checked),
        });
        paneWidgets.push(toggle);
        control.append(toggle.el);
        refresh = () => toggle.setChecked(currentValue(category, field) === true);
        resetValue = () => write(field.default);
        break;
      }
      case 'enum': {
        const options = (field.options ?? []).map((option) => ({
          value: option.value,
          label: option.label[lang],
        }));
        const dropdown = createDropdown({
          options,
          value: String(currentValue(category, field) ?? ''),
          ariaLabel: field.label[lang],
          className: 'settings-dropdown',
          onChange: (value) => write(value),
        });
        paneWidgets.push(dropdown);
        control.append(dropdown.el);
        refresh = () => dropdown.setValue(String(currentValue(category, field) ?? ''));
        resetValue = () => write(field.default);
        break;
      }
      case 'number': {
        const stored = (): number => {
          const value = currentValue(category, field);
          return typeof value === 'number' && Number.isFinite(value) ? value : Number(field.default);
        };
        const parse = (raw: string): number | null => {
          const trimmed = raw.trim();
          if (trimmed.length === 0) return null;
          const parsed = Number(trimmed);
          return Number.isFinite(parsed) ? parsed : null;
        };
        const input: TextFieldWidget = createTextField({
          value: String(stored()),
          ariaLabel: field.label[lang],
          className: 'settings-number',
          onCancel: () => closeSettingsDialog(),
          // Keep the draft untouched while typing: clamp and save only on Enter/blur.
          onInput: () => input.setInvalid(false),
          onSubmit: (raw) => {
            const parsed = parse(raw);
            if (parsed === null) {
              input.setValue(String(stored()));
              input.setInvalid(false);
              return;
            }
            write(parsed);
            input.setInvalid(false);
          },
          onBlur: (raw) => {
            const parsed = parse(raw);
            if (parsed === null) {
              input.setValue(String(stored()));
              input.setInvalid(false);
              return;
            }
            write(parsed);
            input.setInvalid(false);
          },
          onStep: (direction, raw) => {
            const parsed = parse(raw);
            write((parsed ?? stored()) + direction);
            input.setInvalid(false);
          },
        });
        input.input.inputMode = 'numeric';
        paneWidgets.push(input);
        control.append(input.el);
        refresh = () => {
          input.setValue(String(stored()));
          input.setInvalid(false);
        };
        resetValue = () => write(field.default);
        break;
      }
      case 'font': {
        const value = String(currentValue(category, field) ?? '');
        const options = (field.options ?? []).map((option) => ({
          value: option.value,
          label: option.label[lang],
        }));
        const error = h('div', 'settings-error', t('settings.invalidFont'));
        const textInput = createTextField({
          value,
          ariaLabel: field.label[lang],
          className: 'settings-font',
          onCancel: () => closeSettingsDialog(),
          onInput: (next) => {
            const valid = isValidFontFamily(next);
            textInput.setInvalid(!valid);
            error.classList.toggle('is-visible', !valid);
            if (valid) write(next);
          },
        });
        const dropdown = createDropdown({
          options,
          value,
          ariaLabel: field.label[lang],
          className: 'settings-dropdown',
          onChange: (next) => {
            textInput.setValue(next);
            error.classList.remove('is-visible');
            write(next);
          },
        });
        paneWidgets.push(dropdown, textInput);
        control.append(dropdown.el, textInput.el, error);
        refresh = () => {
          const next = String(currentValue(category, field) ?? '');
          dropdown.setValue(next);
          textInput.setValue(next);
          textInput.setInvalid(false);
          error.classList.remove('is-visible');
        };
        resetValue = () => write(field.default);
        break;
      }
      case 'string': {
        const input = createTextField({
          value: String(currentValue(category, field) ?? ''),
          ariaLabel: field.label[lang],
          className: 'settings-string',
          onCancel: () => closeSettingsDialog(),
          onInput: (next) => write(next),
        });
        paneWidgets.push(input);
        control.append(input.el);
        refresh = () => input.setValue(String(currentValue(category, field) ?? ''));
        resetValue = () => write(field.default);
        break;
      }
    }

    row.classList.toggle('is-modified', isModified(field, currentValue(category, field)));
    row.append(text, control, reset.el);
    refreshRow = (): void => {
      refresh();
      row.classList.toggle('is-modified', isModified(field, currentValue(category, field)));
    };
    if (isResourceKey(field.key)) resourceRefreshers.set(field.key, refreshRow);
    return {
      row,
      modified: () => isModified(field, currentValue(category, field)),
      reset: () => {
        resetValue();
        sync();
      },
      refresh: refreshRow,
    };
  }

  function renderSection(category: DialogCategory, section: SettingSection): void {
    const rows: RowHandle[] = [];
    const head = h('div', 'settings-pane-head');
    head.append(h('div', 'settings-section-title', section.title[getLang()]));
    const resetSection = createButton({
      label: t('settings.resetSection'),
      className: 'settings-reset-section',
      onClick: () => {
        void showConfirm({
          title: t('settings.resetSectionTitle'),
          message: t('settings.resetSectionMessage'),
          confirmLabel: t('settings.resetSectionConfirm'),
          cancelLabel: t('settings.cancel'),
          danger: true,
        }).then((ok) => {
          if (!ok || dialogClosed) return;
          for (const entry of rows) entry.reset();
          syncSection();
        });
      },
    });
    paneWidgets.push(resetSection);
    const syncSection = (): void => {
      resetSection.setDisabled(!rows.some((entry) => entry.modified()));
    };
    head.append(resetSection.el);
    pane.append(head);

    for (const field of section.fields) {
      const handle = fieldRow(category, field, syncSection);
      rows.push(handle);
      pane.append(handle.row);
    }
    syncSection();
  }

  function renderFields(category: DialogCategory): void {
    for (const section of category.sections) renderSection(category, section);
  }

  function renderSearchResults(): void {
    const lang = getLang();
    let found = 0;
    for (const category of categories) {
      if (category.kind !== 'fields') continue;
      const hits = category.sections
        .flatMap((section) => section.fields)
        .filter((field) => matches(field, query, lang));
      if (hits.length === 0) continue;
      const group = h('div', 'settings-result-group');
      group.dataset.categoryId = category.id;
      group.append(h('div', 'settings-section-title', category.title[lang]));
      for (const field of hits) {
        group.append(fieldRow(category, field, () => undefined).row);
        found += 1;
      }
      pane.append(group);
    }
    if (found === 0) pane.append(h('div', 'dlg-empty', t('settings.noResults')));
  }

  function scopeLabel(scope: string): string {
    if (scope === 'global') return t('settings.keymap.scope.global');
    if (scope === 'tabs') return t('settings.keymap.scope.tabs');
    if (scope.startsWith('editor:')) {
      const id = scope.slice('editor:'.length);
      const def = getEditor(id);
      return `${t('settings.keymap.scope.editor')}: ${def?.title[getLang()] ?? id}`;
    }
    return scope;
  }

  function formatText(key: Key, vars: Record<string, string | number>): string {
    let text = t(key);
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
    return text;
  }

  function renderKeymap(category: DialogCategory): void {
    pane.append(h('div', 'settings-section-title', category.title[getLang()]));
    pane.append(h('div', 'settings-note', t('settings.keymap.note')));
    const diagnostics = deps.keymap.diagnostics();

    const pathRow = h('div', 'settings-path-row');
    const pathLabel = h('div', 'settings-label', t('settings.keymap.path'));
    const pathValue = h('code', 'settings-path-value', t('settings.keymap.loading'));
    const statusLine = h('div', 'settings-keymap-status', t('settings.keymap.loading'));
    statusLine.dataset.keymapStatus = 'true';
    statusLine.dataset.keymapState = diagnostics.status;
    const open = createButton({
      label: t('settings.keymap.openFolder'),
      disabled: true,
      onClick: () => {
        void host.storageInfo().then((info) => host.openFolder(info.categories.keymap.path));
      },
    });
    paneWidgets.push(open);
    pathRow.append(pathLabel, pathValue, open.el);
    pane.append(pathRow, statusLine);
    void host.storageInfo().then((info) => {
      if (dialogClosed) return;
      const filePath = joinDisplayPath(info.categories.keymap.path, 'keymap.json');
      pathValue.textContent = filePath;
      statusLine.textContent = formatText(
        `settings.keymap.status.${diagnostics.status}` as Key,
        { path: filePath, count: diagnostics.overrides },
      );
      open.setDisabled(false);
    });

    if (diagnostics.issues.length > 0) {
      const issues = h('div', 'settings-keymap-issues');
      issues.dataset.keymapIssues = 'true';
      issues.append(h('div', 'settings-label', t('settings.keymap.issuesTitle')));
      const list = h('ul', 'settings-keymap-issue-list');
      for (const issue of diagnostics.issues) {
        const item = h(
          'li',
          'settings-keymap-issue',
          formatText(`settings.keymap.issue.${issue.reason}` as Key, {
            index: issue.index ?? '',
            detail: issue.detail ?? '',
          }),
        );
        item.dataset.keymapIssueReason = issue.reason;
        if (issue.index !== undefined) item.dataset.keymapIssueIndex = String(issue.index);
        list.append(item);
      }
      issues.append(list);
      pane.append(issues);
    }

    const help = h('div', 'settings-keymap-help');
    help.append(
      h('div', 'settings-label', t('settings.keymap.formatTitle')),
      h('div', 'settings-note', t('settings.keymap.formatDesc')),
      h('div', 'settings-label', t('settings.keymap.exampleTitle')),
    );
    const example = h('pre', 'settings-keymap-example');
    example.textContent = `{
  "bindings": [
    { "key": "ctrl+alt+t", "command": "app.cycleTheme" },
    { "key": "x", "command": "refresh", "scope": "editor:info" },
    { "key": "r", "command": null, "scope": "editor:info" },
    { "key": "f11", "command": null }
  ]
}`;
    help.append(example, h('div', 'settings-note', t('settings.keymap.limitNote')));

    const userByKey = new Map<string, Binding>();
    for (const binding of deps.keymap.allUser()) {
      userByKey.set(`${binding.scope ?? 'global'}|${normalizeCombo(binding.key)}`, binding);
    }
    const rows: Array<{ scope: string; key: string; command: string | null; user: boolean }> = [];
    for (const binding of deps.keymap.allDefaults()) {
      const scope = binding.scope ?? 'global';
      const id = `${scope}|${normalizeCombo(binding.key)}`;
      const override = userByKey.get(id);
      userByKey.delete(id);
      rows.push({
        scope,
        key: binding.key,
        command: override ? override.command : binding.command,
        user: override !== undefined,
      });
    }
    for (const binding of userByKey.values()) {
      rows.push({
        scope: binding.scope ?? 'global',
        key: binding.key,
        command: binding.command,
        user: true,
      });
    }

    const list = h('div', 'settings-keymap-list');
    if (rows.length === 0) list.append(h('div', 'dlg-empty', t('settings.keymap.empty')));
    for (const entry of rows) {
      const row = h('div', 'settings-keymap-row');
      row.dataset.keymapScope = entry.scope;
      row.dataset.keymapKey = entry.key;
      row.append(
        h('span', 'settings-keymap-scope', scopeLabel(entry.scope)),
        h('code', 'settings-keymap-key', entry.key),
        h('code', 'settings-keymap-command', entry.command ?? t('settings.keymap.unbound')),
        h(
          'span',
          `settings-badge settings-badge--${entry.user ? 'user' : 'default'}`,
          entry.user ? t('settings.keymap.user') : t('settings.keymap.default'),
        ),
      );
      list.append(row);
    }

    pane.append(list, help);
  }

  function renderPane(): void {
    if (dialogClosed) return;
    destroyPane();
    if (query.trim().length > 0) {
      renderSearchResults();
      return;
    }
    const category = categoryById(selectedId);
    if (!category) return;
    if (category.kind === 'fields') {
      renderFields(category);
      return;
    }
    if (category.kind === 'resources') {
      const monitor = createResourceMonitor(host);
      paneWidgets.push(monitor);
      pane.append(monitor.el);
      renderFields(category);
      return;
    }
    if (category.kind === 'keymap') {
      renderKeymap(category);
      return;
    }
    if (category.kind === 'modulepacks') {
      modulepacksSection = createModulePacksSection(host, deps.settings);
      pane.append(modulepacksSection.el);
      return;
    }
    storageSection = createStorageSection(host, { onCancel: () => closeSettingsDialog() });
    pane.append(storageSection.el);
  }

  // Tab trap only; Escape is handled on document (see onEscapeKeyDown).
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Tab' || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    const focusables = [
      ...new Set(
        [...box.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled]), [tabindex="0"]')].filter(
          (el) => el.tabIndex >= 0 && isElementVisible(el),
        ),
      ),
    ];
    if (focusables.length === 0) return;
    const at = focusables.indexOf(document.activeElement as HTMLElement);
    const next = e.shiftKey
      ? at <= 0
        ? focusables.length - 1
        : at - 1
      : at === focusables.length - 1
        ? 0
        : at + 1;
    focusables[next]?.focus();
  };
  box.addEventListener('keydown', onKeyDown, true);

  document.body.append(backdrop);
  openDialog = backdrop;
  updateNav();
  renderPane();
  navItems.find((item) => item.category.id === selectedId)?.el.focus();
}
