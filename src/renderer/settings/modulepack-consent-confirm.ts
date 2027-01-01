// Consent confirmation dialog (M3b-1): shown before recording execution consent
// for a module pack. Uses the project's widgets and lists every permission.
import type { PackPermission } from '../../shared/modulepack';
import { t } from '../i18n';
import type { Key } from '../i18n';
import { createButton } from '../ui/button';
import { createModulePermissionTable } from './modulepack-permission-table';
import type { ModulePermissionRow } from './modulepack-permission-table';
import { captureFocusArea, restoreFocus } from '../ui/focus-restore';

let nextId = 0;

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

export interface ModulePackConsentConfirmOptions {
  readonly name: string;
  readonly permissions: readonly PackPermission[];
  /** Declared network hosts; listed under the network permission (M3c-3). */
  readonly networkHosts?: readonly string[];
  /** Per-module narrowing shown as a table (M4b); consent stays pack-wide. */
  readonly modules?: readonly ModulePermissionRow[];
  /** Declared secrets with destination hosts (M4a-1; labels only, never values). */
  readonly secrets?: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly hosts: readonly string[];
  }>;
}

export function showModulePackConsentConfirm(
  options: ModulePackConsentConfirmOptions,
): Promise<boolean> {
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const previousArea = captureFocusArea(previousFocus);
  const titleId = `modulepack-consent-title-${(nextId += 1)}`;

  const backdrop = h('div', 'dlg-backdrop');
  backdrop.dataset.modulepackConsentConfirm = 'true';
  const box = h('div', 'dlg modulepack-consent-dialog');
  box.setAttribute('role', 'alertdialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', titleId);
  backdrop.append(box);

  const title = h('div', 'dlg-title', t('settings.modulepacks.consent.confirmTitle'));
  title.id = titleId;
  const intro = h(
    'div',
    'dlg-message',
    t('settings.modulepacks.consent.confirmIntro').replace('{name}', options.name),
  );
  const warning = h(
    'div',
    'modulepack-consent-warning',
    t('settings.modulepacks.consent.executeWarning'),
  );
  warning.dataset.consentExecuteWarning = 'true';
  const permissionTitle = h(
    'div',
    'modulepack-consent-permissions-title',
    t('settings.modulepacks.consent.requestedPermissions'),
  );
  const list = h('ul', 'modulepack-consent-permissions');
  list.dataset.consentPermissions = 'true';
  if (options.permissions.length === 0) {
    list.append(
      h(
        'li',
        'modulepack-consent-permission modulepack-consent-permission--none',
        t('settings.modulepacks.permissionsNone'),
      ),
    );
  } else {
    for (const permission of options.permissions) {
      const item = h(
        'li',
        'modulepack-consent-permission',
        t(`settings.modulepacks.permission.${permission}` as Key),
      );
      item.dataset.consentPermission = permission;
      if (permission === 'network' && (options.networkHosts?.length ?? 0) > 0) {
        const hosts = h('ul', 'modulepack-consent-network-hosts');
        hosts.dataset.consentNetworkHosts = 'true';
        for (const host of options.networkHosts ?? []) {
          const hostItem = h('li', 'modulepack-consent-network-host', host);
          hostItem.dataset.consentNetworkHost = host;
          hosts.append(hostItem);
        }
        item.append(hosts);
        const note = h(
          'div',
          'modulepack-consent-network-note',
          t('settings.modulepacks.consent.networkHostsNote'),
        );
        note.dataset.consentNetworkNote = 'true';
        item.append(note);
      }
      if (permission === 'secrets' && (options.secrets?.length ?? 0) > 0) {
        const secrets = h('ul', 'modulepack-consent-secrets');
        secrets.dataset.consentSecrets = 'true';
        for (const secret of options.secrets ?? []) {
          const secretItem = h(
            'li',
            'modulepack-consent-secret',
            `${secret.label}: ${secret.hosts.join(', ')}`,
          );
          secretItem.dataset.consentSecret = secret.id;
          secrets.append(secretItem);
        }
        item.append(secrets);
        const note = h(
          'div',
          'modulepack-consent-secrets-note',
          t('settings.modulepacks.consent.secretsNote'),
        );
        note.dataset.consentSecretsNote = 'true';
        item.append(note);
      }
      list.append(item);
    }
  }
  box.append(title, intro, warning, permissionTitle, list);
  const permissionTable = createModulePermissionTable(
    options.permissions,
    options.modules ?? [],
  );
  if (permissionTable !== null) box.append(permissionTable);

  const actions = h('div', 'dlg-actions dlg-actions-end');
  let settled = false;
  let resolveResult: (value: boolean) => void = () => undefined;
  const result = new Promise<boolean>((resolve) => {
    resolveResult = resolve;
  });

  const cancelBtn = createButton({
    label: t('settings.cancel'),
    onClick: () => close(false),
  });
  const confirmBtn = createButton({
    label: t('settings.modulepacks.consent.confirmLabel'),
    variant: 'danger',
    onClick: () => close(true),
  });
  confirmBtn.el.dataset.consentConfirmSubmit = 'true';
  cancelBtn.el.dataset.consentConfirmCancel = 'true';
  actions.append(cancelBtn.el, confirmBtn.el);
  box.append(actions);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(false);
      return;
    }
    if (e.key !== 'Tab') return;
    e.preventDefault();
    e.stopPropagation();
    const focusables = [cancelBtn.el, confirmBtn.el];
    const at = focusables.indexOf(document.activeElement as HTMLButtonElement);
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
  const onBackdrop = (e: PointerEvent): void => {
    if (e.target === backdrop) close(false);
  };
  backdrop.addEventListener('pointerdown', onBackdrop);

  function close(value: boolean): void {
    if (settled) return;
    settled = true;
    box.removeEventListener('keydown', onKeyDown, true);
    backdrop.removeEventListener('pointerdown', onBackdrop);
    cancelBtn.destroy();
    confirmBtn.destroy();
    backdrop.remove();
    restoreFocus(previousFocus, { area: previousArea, root: document.getElementById('screen') });
    resolveResult(value);
  }

  document.body.append(backdrop);
  cancelBtn.el.focus();
  return result;
}
