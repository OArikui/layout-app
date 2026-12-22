// E2E-only fixture module packs. Loaded only when the test harness appends
// `?e2eModulePacks=1` (no disk/network loading, no third-party code).
import { registerModulePackForTests } from './editors';

export function registerE2EModulePacks(): void {
  registerModulePackForTests(
    {
      id: 'acme.tools',
      name: { ja: 'Acme ツール', en: 'Acme Tools' },
      version: '1.0.0',
    },
    [
      {
        id: 'scratchpad',
        title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
      },
      {
        id: 'calendar',
        title: { ja: 'カレンダー', en: 'Calendar' },
      },
    ],
  );
  registerModulePackForTests(
    {
      id: 'example.notes',
      name: { ja: 'サンプルノート', en: 'Sample Notes' },
      version: '0.1.0',
    },
    [
      {
        id: 'checklist',
        title: { ja: 'チェックリスト', en: 'Checklist' },
      },
    ],
  );
}
