import type { HostAPI } from '../../src/shared/host';

/** A no-op HostAPI for renderer unit tests; override only what the test needs. */
export function createFakeHost(overrides: Partial<HostAPI> = {}): HostAPI {
  const base: HostAPI = {
    kind: 'browser',
    windowLabel: 'main',
    load: async () => null,
    save: async () => undefined,
    remove: async () => undefined,
    list: async () => [],
    dataPath: async () => '(fake)',
    listWindows: async () => [],
    openWindow: async () => undefined,
    setFullscreen: async () => undefined,
    isFullscreen: async () => false,
    onBeforeQuit: () => undefined,
    quit: async () => undefined,
  };
  return { ...base, ...overrides };
}
