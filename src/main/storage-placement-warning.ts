/**
 * Startup warning for a data placement that overlaps the application folder
 * (Issue #51). The risk text stays abstract on purpose: the concrete failure
 * that prompted this is one example, and placement can cause other problems.
 * "Keep" records an acknowledgement; "resolve" moves data to the default
 * location. Neither choice is forced.
 */
import type { StoragePlacementRisk } from '../shared/storage';

export type StorageWarningLang = 'ja' | 'en';

export interface StorageWarningText {
  title: string;
  message: string;
  detail: string;
  resolve: string;
  keep: string;
  resolveFailedTitle: string;
  resolveFailed: string;
}

export function storageWarningText(
  lang: StorageWarningLang,
  risk: StoragePlacementRisk,
): StorageWarningText {
  const paths = risk.paths.join('\n');
  if (lang === 'ja') {
    return {
      title: 'データの保存先に問題があります',
      message: 'データの保存先に問題があります',
      detail:
        '保存先がアプリ本体のフォルダと重なっているため、アップデートや再インストールで' +
        'データが消える可能性があります。その他、保存先の配置によっては予期しない問題が' +
        `起きる場合があります。\n\n保存先:\n${paths}\n\n` +
        '「解決する」を選ぶと、データを既定の保存先へ移動して再起動します。' +
        '「このまま使う」を選ぶと、この配置を記録し、保存先が変わるまで警告しません。',
      resolve: '解決する（推奨）',
      keep: 'このまま使う',
      resolveFailedTitle: '保存先を移動できませんでした',
      resolveFailed:
        'データを既定の保存先へ移動できませんでした。設定画面の「保存先」から移動してください。' +
        'このまま起動します。',
    };
  }
  return {
    title: 'Problem with the data location',
    message: 'Problem with the data location',
    detail:
      'The data location overlaps the application folder, so an update or ' +
      'reinstall may delete your data. Other unexpected problems can also ' +
      `follow from where data is placed.\n\nLocation:\n${paths}\n\n` +
      'Choose "Resolve" to move the data to the default location and restart. ' +
      'Choose "Keep using it" to record this placement and stop warning ' +
      'until the location changes.',
    resolve: 'Resolve (recommended)',
    keep: 'Keep using it',
    resolveFailedTitle: 'Could not move the data location',
    resolveFailed:
      'The data could not be moved to the default location. Move it from ' +
      'Settings > Storage instead. The app will start as-is.',
  };
}

export interface StoragePlacementWarningDeps {
  readonly risk: StoragePlacementRisk | null;
  readonly lang: StorageWarningLang;
  /** Shows the warning; resolves to 0 for resolve, 1 for keep. */
  readonly choose: (text: StorageWarningText) => Promise<number>;
  readonly acknowledge: () => Promise<void>;
  /** Moves data to the default location; true when it succeeded. */
  readonly resolve: () => Promise<boolean>;
  readonly showResolveFailed: (text: StorageWarningText) => Promise<void>;
}

export type StoragePlacementWarningOutcome = 'none' | 'kept' | 'resolved' | 'resolve-failed';

export async function handleStoragePlacementWarning(
  deps: StoragePlacementWarningDeps,
): Promise<StoragePlacementWarningOutcome> {
  if (deps.risk === null || deps.risk.acknowledged) return 'none';
  const text = storageWarningText(deps.lang, deps.risk);
  const choice = await deps.choose(text);
  if (choice === 1) {
    await deps.acknowledge();
    return 'kept';
  }
  if (await deps.resolve()) return 'resolved';
  await deps.showResolveFailed(text);
  return 'resolve-failed';
}
