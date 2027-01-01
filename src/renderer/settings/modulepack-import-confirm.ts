// Import confirmation dialog (M2c): shows the staged pack summary and warnings
// using the project's widgets. The renderer only sends the token back to main.
import type { ModulePackImportSummary } from '../../shared/modulepack-loader';
import type { PackPermission } from '../../shared/modulepack';
import { getLang, t } from '../i18n';
import type { Key } from '../i18n';
import { createButton } from '../ui/button';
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

function permissionsLabel(permissions: readonly PackPermission[]): string {
  if (permissions.length === 0) return t('settings.modulepacks.permissionsNone');
  return permissions
    .map((permission) => t(`settings.modulepacks.permission.${permission}` as Key))
    .join(', ');
}

function detailRow(label: string, value: string, dataKey: string): HTMLElement {
  const row = h('div', 'modulepack-import-detail');
  row.dataset.importDetail = dataKey;
  row.append(
    h('span', 'modulepack-import-detail-label', label),
    h('span', 'modulepack-import-detail-value', value),
  );
  return row;
}

export function showModulePackImportConfirm(summary: ModulePackImportSummary): Promise<boolean> {
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const previousArea = captureFocusArea(previousFocus);
  const titleId = `modulepack-import-title-${(nextId += 1)}`;
  const lang = getLang();

  const backdrop = h('div', 'dlg-backdrop');
  backdrop.dataset.modulepackImportConfirm = 'true';
  const box = h('div', 'dlg modulepack-import-dialog');
  box.setAttribute('role', 'alertdialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', titleId);
  backdrop.append(box);

  const title = h('div', 'dlg-title', t('settings.modulepacks.import.confirmTitle'));
  title.id = titleId;
  const executionWarning = h(
    'div',
    'modulepack-import-warning modulepack-import-warning--danger',
    t('settings.modulepacks.import.executionWarning'),
  );
  executionWarning.dataset.importExecutionWarning = 'true';
  box.append(
    title,
    h('div', 'dlg-message', t('settings.modulepacks.import.confirmIntro')),
    executionWarning,
  );

  const details = h('div', 'modulepack-import-details');
  details.append(
    detailRow(t('settings.modulepacks.import.fieldName'), summary.name[lang], 'name'),
    detailRow(t('settings.modulepacks.id'), summary.packId, 'id'),
    detailRow(t('settings.modulepacks.version'), summary.version, 'version'),
    detailRow(
      t('settings.modulepacks.author'),
      summary.author ?? t('settings.modulepacks.import.noAuthor'),
      'author',
    ),
    detailRow(t('settings.modulepacks.modules'), String(summary.moduleCount), 'modules'),
    detailRow(
      t('settings.modulepacks.permissions'),
      permissionsLabel(summary.permissions),
      'permissions',
    ),
  );
  if (summary.networkHosts.length > 0) {
    const hostsRow = detailRow(
      t('settings.modulepacks.networkHosts'),
      summary.networkHosts.join(', '),
      'networkHosts',
    );
    hostsRow.dataset.importNetworkHosts = 'true';
    details.append(hostsRow);
  }
  if (summary.secrets.length > 0) {
    const secretsRow = detailRow(
      t('settings.modulepacks.import.secrets'),
      summary.secrets
        .map((secret) => `${secret.label[lang]}: ${secret.hosts.join(', ')}`)
        .join('; '),
      'secrets',
    );
    secretsRow.dataset.importSecrets = 'true';
    details.append(secretsRow);
  }
  if (summary.replacesExisting) {
    if (summary.existingVersion !== null) {
      details.append(
        detailRow(
          t('settings.modulepacks.import.existingVersion'),
          summary.existingVersion,
          'existingVersion',
        ),
      );
    }
    const replaceWarning = h(
      'div',
      'modulepack-import-warning',
      t('settings.modulepacks.import.replaceWarning'),
    );
    replaceWarning.dataset.importReplaceWarning = 'true';
    details.append(replaceWarning);
    if (summary.existingPermissions !== undefined) {
      const newlyAdded = summary.permissions.filter(
        (permission) => !summary.existingPermissions?.includes(permission),
      );
      if (newlyAdded.length > 0) {
        const added = detailRow(
          t('settings.modulepacks.import.addedPermissions'),
          permissionsLabel(newlyAdded),
          'addedPermissions',
        );
        added.classList.add('modulepack-import-added-permissions');
        added.dataset.importAddedPermissions = 'true';
        details.append(added);
      }
      const addedHosts = summary.networkHosts.filter(
        (host) => !summary.existingNetworkHosts?.includes(host),
      );
      if (addedHosts.length > 0) {
        const added = detailRow(
          t('settings.modulepacks.import.addedNetworkHosts'),
          addedHosts.join(', '),
          'addedNetworkHosts',
        );
        added.classList.add('modulepack-import-added-permissions');
        added.dataset.importAddedNetworkHosts = 'true';
        details.append(added);
      }
      const addedSecrets = summary.secrets.filter((secret) => {
        const existing = summary.existingSecrets?.find((entry) => entry.id === secret.id);
        return (
          existing === undefined || secret.hosts.some((host) => !existing.hosts.includes(host))
        );
      });
      if (addedSecrets.length > 0) {
        const added = detailRow(
          t('settings.modulepacks.import.addedSecrets'),
          addedSecrets
            .map((secret) => `${secret.label[lang]}: ${secret.hosts.join(', ')}`)
            .join('; '),
          'addedSecrets',
        );
        added.classList.add('modulepack-import-added-permissions');
        added.dataset.importAddedSecrets = 'true';
        details.append(added);
      }
    }
  }
  if (summary.downgrade) {
    const downgradeWarning = h(
      'div',
      'modulepack-import-warning modulepack-import-warning--danger',
      t('settings.modulepacks.import.downgradeWarning'),
    );
    downgradeWarning.dataset.importDowngradeWarning = 'true';
    details.append(downgradeWarning);
  }
  box.append(details);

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
    label: summary.replacesExisting
      ? t('settings.modulepacks.import.replaceConfirm')
      : t('settings.modulepacks.import.confirm'),
    variant: summary.downgrade || summary.replacesExisting ? 'danger' : 'primary',
    onClick: () => close(true),
  });
  confirmBtn.el.dataset.importConfirmSubmit = 'true';
  cancelBtn.el.dataset.importConfirmCancel = 'true';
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
