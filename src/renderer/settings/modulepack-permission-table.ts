// Per-module permission table (M4b), shared by the Settings pack detail and
// the consent confirmation dialog. Rows are modules, columns are the pack's
// declared permissions; a module that omits `permissions` inherits the whole
// pack set and shows every column granted, with a footnote saying so.
// In Settings the cells are toggles for the user's per-module cap (D6):
// effective = declared ∩ pack grant ∩ cap. The consent dialog passes no
// onChange and stays read-only.
import { PACK_PERMISSIONS } from '../../shared/modulepack';
import type { PackPermission } from '../../shared/modulepack';
import { t } from '../i18n';
import type { Key } from '../i18n';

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

export interface ModulePermissionRow {
  readonly id: string;
  /** Localized module title, already resolved by the caller. */
  readonly title: string;
  /** Declared narrowing, or null/undefined when the module inherits. */
  readonly permissions?: readonly PackPermission[] | null;
  /** User cap (D6); undefined inherits the pack grant, [] means none. */
  readonly cap?: readonly PackPermission[] | undefined;
}

export interface ModulePermissionTableOptions {
  /**
   * Called with the module's new cap when a cell is toggled. Only cells the
   * module declares are toggleable; the caller persists via main and
   * re-renders from the fresh scan.
   */
  readonly onToggle?: (moduleId: string, cap: PackPermission[]) => void;
}

/**
 * Builds the table, or null when the pack declares no permissions (the
 * surrounding UI already says "(none)" in that case). Columns follow the
 * canonical permission order, restricted to the pack declaration.
 */
export function createModulePermissionTable(
  packPermissions: readonly PackPermission[],
  modules: readonly ModulePermissionRow[],
  options: ModulePermissionTableOptions = {},
): HTMLElement | null {
  const columns = PACK_PERMISSIONS.filter((permission) => packPermissions.includes(permission));
  if (columns.length === 0 || modules.length === 0) return null;

  const wrap = h('div', 'modulepack-permission-table-wrap');
  wrap.dataset.modulepackPermissionTable = 'true';
  wrap.append(
    h('div', 'modulepack-permission-table-title', t('settings.modulepacks.modulePermissions')),
  );
  const table = h('table', 'modulepack-permission-table');
  const head = h('tr');
  head.append(h('th', 'modulepack-permission-table-module', t('settings.modulepacks.modules')));
  for (const permission of columns) {
    const cell = h(
      'th',
      'modulepack-permission-table-permission',
      t(`settings.modulepacks.permissionShort.${permission}` as Key),
    );
    cell.dataset.permission = permission;
    head.append(cell);
  }
  const thead = h('thead');
  thead.append(head);
  table.append(thead);

  const tbody = h('tbody');
  let anyInherit = false;
  for (const mod of modules) {
    const inherited = mod.permissions === undefined || mod.permissions === null;
    if (inherited) anyInherit = true;
    const declared = inherited ? packPermissions : mod.permissions;
    const row = h('tr');
    row.dataset.modulepackPermissionRow = mod.id;
    const name = h('th', 'modulepack-permission-table-module', `${mod.title} (${mod.id})`);
    name.scope = 'row';
    row.append(name);
    for (const permission of columns) {
      const isDeclared = declared.includes(permission);
      const granted = isDeclared && (mod.cap === undefined || mod.cap.includes(permission));
      const cell = h(
        'td',
        `modulepack-permission-table-cell${
          granted ? ' modulepack-permission-table-cell--granted' : ''
        }`,
      );
      if (options.onToggle !== undefined && isDeclared) {
        const button = h(
          'button',
          'modulepack-permission-table-toggle',
          granted ? '✓' : '—',
        );
        button.type = 'button';
        button.dataset.modulepackPermissionToggle = mod.id;
        button.dataset.permission = permission;
        button.setAttribute('aria-pressed', String(granted));
        button.addEventListener('click', () => {
          const current = mod.cap ?? packPermissions;
          const next = granted
            ? current.filter((item) => item !== permission)
            : [...current, permission];
          options.onToggle?.(mod.id, next);
        });
        cell.append(button);
      } else {
        cell.textContent = granted ? '✓' : '—';
      }
      cell.dataset.moduleId = mod.id;
      cell.dataset.permission = permission;
      cell.dataset.granted = String(granted);
      cell.setAttribute(
        'aria-label',
        `${mod.title}: ${t(`settings.modulepacks.permissionShort.${permission}` as Key)} ${
          granted
            ? t('settings.modulepacks.permissionGranted')
            : t('settings.modulepacks.permissionNotGranted')
        }`,
      );
      row.append(cell);
    }
    tbody.append(row);
  }
  table.append(tbody);
  wrap.append(table);
  if (anyInherit) {
    wrap.append(
      h(
        'div',
        'modulepack-permission-table-note',
        t('settings.modulepacks.modulePermissionsInherit'),
      ),
    );
  }
  return wrap;
}
