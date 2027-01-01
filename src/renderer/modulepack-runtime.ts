/**
 * Sandboxed module pack runtime (M3b-2): one iframe per area instance,
 * `sandbox="allow-scripts"` only (opaque origin), served from `lmpack://`.
 * All communication goes through bridge protocol v1 over a MessagePort;
 * the pack never sees the host DOM, preload, or Node.
 */
import { getLang, onLangChange, t } from './i18n';
import type { EditorContext, EditorInstance } from './editors';
import { ModulePackBridgeCore } from './modulepack-bridge';
import { createButton } from './ui/button';
import type { ButtonWidget } from './ui/button';
import { moduleHostCommandId } from '../shared/modulepack-bridge';
import type { BridgeMessage } from '../shared/modulepack-bridge';
import { normalizeCombo } from '../shared/modulepack';
import type {
  ModulePackKeyBinding,
  ModulePackManifest,
  ModulePackModule,
  PackPermission,
} from '../shared/modulepack';
import type {
  ModulePackFilesRequest,
  ModulePackFilesResult,
  ModulePackFoldersRequest,
  ModulePackFoldersResult,
  ModulePackNetworkFetchRequest,
  ModulePackNetworkFetchResult,
  ModulePackSecretHasResult,
  ModulePackStorageRequest,
  ModulePackStorageResult,
  ModulePackUnloadReason,
} from '../shared/modulepack-loader';

export interface ExecutablePackOptions {
  /** Permissions actually granted to the pack (declared and consented). */
  permissions: readonly PackPermission[];
  /** Disables the pack (stops it live, M3c-1); shown on failure overlays. */
  onDisable?: (packId: string) => Promise<boolean>;
  /** Private-storage forwarding to main for this pack/module instance. */
  storage?: (request: ModulePackStorageRequest) => Promise<ModulePackStorageResult>;
  /** Network forwarding to main for this pack instance (M3c-4). */
  networkFetch?: (
    request: ModulePackNetworkFetchRequest,
  ) => Promise<ModulePackNetworkFetchResult>;
  /** Files forwarding to main for this pack/module instance (M3c-5). */
  files?: (request: ModulePackFilesRequest) => Promise<ModulePackFilesResult>;
  /** Folders forwarding to main for this pack/module instance (M4c). */
  folders?: (request: ModulePackFoldersRequest) => Promise<ModulePackFoldersResult>;
  /** Secret presence forwarding to main for this pack instance (M4a-2). */
  secretsHas?: (secretId: string) => Promise<ModulePackSecretHasResult>;
}

/**
 * Live instances by pack id (M3c-1). When main revokes consent, disables,
 * uninstalls, or replaces a pack, every instance in every window is torn
 * down and replaced by a restart placeholder; the saved layout keeps the
 * module id so the next launch restores the right state.
 */
const liveInstances = new Map<string, Set<(reason: ModulePackUnloadReason) => void>>();

function registerLiveInstance(
  packId: string,
  unload: (reason: ModulePackUnloadReason) => void,
): () => void {
  let instances = liveInstances.get(packId);
  if (instances === undefined) {
    instances = new Set();
    liveInstances.set(packId, instances);
  }
  instances.add(unload);
  return () => {
    instances.delete(unload);
    if (instances.size === 0) liveInstances.delete(packId);
  };
}

/** Stops every running instance of a pack in this window. Returns the count. */
export function unloadModulePack(packId: string, reason: ModulePackUnloadReason): number {
  const instances = liveInstances.get(packId);
  if (instances === undefined) return 0;
  let count = 0;
  for (const unload of [...instances]) {
    unload(reason);
    count += 1;
  }
  return count;
}

/** Watchdog: ping every 5s; 15s without a pong shows the unresponsive state. */
export const MODULEPACK_PING_INTERVAL_MS = 5_000;
export const MODULEPACK_UNRESPONSIVE_MS = 15_000;
/** A module that never reports ready within this window is treated as hung. */
export const MODULEPACK_READY_TIMEOUT_MS = 15_000;

/**
 * KeyboardEvents re-dispatched from a module iframe's `input.keydown`.
 * The Screen key handler treats these as untrusted: they only target the
 * sending module's area and only run allowlisted host commands, because
 * pack code can forge bridge messages (e.g. by replacing
 * `MessagePort.prototype.postMessage` inside the iframe).
 */
const forwardedKeyEvents = new WeakSet<KeyboardEvent>();

export function isForwardedModuleKeyEvent(event: KeyboardEvent): boolean {
  return forwardedKeyEvents.has(event);
}

const THEME_TOKEN_VARS: ReadonlyArray<readonly [string, string]> = [
  ['bg', '--c-bg'],
  ['surface', '--c-surface'],
  ['header', '--c-header'],
  ['border', '--c-border'],
  ['text', '--c-text'],
  ['text-dim', '--c-text-dim'],
  ['highlight', '--c-highlight'],
  ['active', '--c-active'],
  ['danger', '--c-danger'],
  ['warning', '--c-warning'],
  ['success', '--c-success'],
  ['font-ui', '--font-ui'],
  ['font-mono', '--font-mono'],
  ['font-size', '--font-size'],
  ['radius', '--radius'],
];

/** Current host theme tokens, as sent to modules (`--lm-<name>` in the iframe). */
export function currentThemeTokens(): Record<string, string> {
  const tokens: Record<string, string> = {};
  if (typeof document === 'undefined') return tokens;
  const computed = getComputedStyle(document.documentElement);
  for (const [name, cssVar] of THEME_TOKEN_VARS) {
    const value = computed.getPropertyValue(cssVar).trim();
    if (value.length > 0 && value.length <= 128) tokens[name] = value;
  }
  return tokens;
}

export interface KeymapConflict {
  packId: string;
  moduleId: string;
  key: string;
  command: string;
}

/**
 * Splits manifest keymap entries into registerable bindings and conflicts.
 * A key already bound globally (global/tabs defaults, module-switch
 * shortcuts, or an earlier pack's shortcut) disables only that key.
 */
export function filterModuleKeymap(
  manifest: ModulePackManifest,
  mod: ModulePackModule,
  globalCombos: ReadonlySet<string>,
): { bindings: ModulePackKeyBinding[]; conflicts: KeymapConflict[] } {
  const bindings: ModulePackKeyBinding[] = [];
  const conflicts: KeymapConflict[] = [];
  const seen = new Set<string>();
  for (const entry of mod.keymap ?? []) {
    const combo = normalizeCombo(entry.key);
    if (globalCombos.has(combo) || seen.has(combo)) {
      conflicts.push({
        packId: manifest.id,
        moduleId: mod.id,
        key: entry.key,
        command: entry.command,
      });
      continue;
    }
    seen.add(combo);
    bindings.push(entry);
  }
  return { bindings, conflicts };
}

type OverlayKind =
  | 'loading'
  | 'error'
  | 'unresponsive'
  | 'disconnected'
  | 'disabled'
  | 'unloaded';

export function createExecutableModuleEditor(
  manifest: ModulePackManifest,
  mod: ModulePackModule,
  keymapBindings: readonly ModulePackKeyBinding[],
  options: ExecutablePackOptions,
): (ctx: EditorContext) => EditorInstance {
  const storedId = `${manifest.id}/${mod.id}`;
  return (ctx) => {
    const root = document.createElement('div');
    root.className = 'ed-modulepack';
    root.dataset.packId = manifest.id;
    root.dataset.moduleId = storedId;

    const settingKeys: string[] = [];
    for (const section of mod.settings ?? []) {
      for (const field of section.fields) settingKeys.push(field.key);
    }
    const settingsValues = (): Record<string, unknown> => {
      const values: Record<string, unknown> = {};
      for (const key of settingKeys) values[key] = ctx.settings.get(key) ?? null;
      return values;
    };

    let disposed = false;
    // Set by unloadModulePack: the frame is gone for this launch and the
    // reload button must not resurrect it (restart applies the new state).
    let unloaded = false;
    let generation = 0;
    let iframe: HTMLIFrameElement | null = null;
    let port: MessagePort | null = null;
    let core: ModulePackBridgeCore | null = null;
    let ready = false;
    let visible = ctx.isVisible();
    let lastPongAt = 0;
    let pingTimer: number | undefined;
    let readyTimer: number | undefined;
    let overlay: HTMLElement | null = null;
    let overlayKind: OverlayKind | null = null;
    let overlayButtons: ButtonWidget[] = [];
    let themeObserver: MutationObserver | null = null;

    const post = (message: BridgeMessage): void => {
      try {
        port?.postMessage(message);
      } catch {
        /* Port already closed; dispose path handles cleanup. */
      }
    };

    const clearOverlay = (): void => {
      for (const button of overlayButtons) button.destroy();
      overlayButtons = [];
      overlay?.remove();
      overlay = null;
      overlayKind = null;
    };

    const showOverlay = (kind: OverlayKind, detail?: string): void => {
      // The watchdog re-reports unresponsiveness every ping; rebuilding the
      // overlay would destroy its buttons mid-click. Show it once.
      if (kind === 'unresponsive' && overlayKind === 'unresponsive') return;
      clearOverlay();
      overlayKind = kind;
      const box = document.createElement('div');
      box.className = 'ed-modulepack-overlay';
      box.dataset.modulepackState = kind;
      const text = document.createElement('div');
      text.className = 'ed-modulepack-overlay-text';
      text.textContent =
        kind === 'loading'
          ? t('editor.packLoading')
          : kind === 'error'
            ? `${t('editor.packError')}${detail ? `: ${detail}` : ''}`
            : kind === 'unresponsive'
              ? t('editor.packUnresponsive')
              : kind === 'disconnected'
                ? t('editor.packDisconnected')
                : kind === 'unloaded'
                  ? detail === 'disabled'
                    ? t('editor.packUnloaded.disabled')
                    : detail === 'uninstalled'
                      ? t('editor.packUnloaded.uninstalled')
                      : detail === 'replaced'
                        ? t('editor.packUnloaded.replaced')
                        : t('editor.packUnloaded.revoked')
                  : t('editor.packDisableRestart');
      box.append(text);
      if (kind !== 'loading' && kind !== 'disabled' && kind !== 'unloaded') {
        const actions = document.createElement('div');
        actions.className = 'ed-modulepack-overlay-actions';
        const reload = createButton({
          label: t('editor.packReload'),
          onClick: () => start(),
        });
        overlayButtons.push(reload);
        actions.append(reload.el);
        if (options.onDisable) {
          const disable = createButton({
            label: t('editor.packDisable'),
            variant: 'danger',
            onClick: () => {
              void options
                .onDisable?.(manifest.id)
                .then((ok) => {
                  // Main also broadcasts the live unload; only fall back to
                  // the local overlay when that event did not already run.
                  if (ok && !disposed && !unloaded) {
                    teardownFrame();
                    showOverlay('disabled');
                  }
                })
                .catch(() => undefined);
            },
          });
          overlayButtons.push(disable);
          actions.append(disable.el);
        }
        box.append(actions);
      }
      overlay = box;
      root.append(box);
    };

    const stopTimers = (): void => {
      if (pingTimer !== undefined) window.clearInterval(pingTimer);
      if (readyTimer !== undefined) window.clearTimeout(readyTimer);
      pingTimer = undefined;
      readyTimer = undefined;
    };

    const teardownFrame = (): void => {
      stopTimers();
      if (core && port) {
        post(core.event('lifecycle.dispose', {}));
      }
      core?.dispose();
      core = null;
      try {
        port?.close();
      } catch {
        /* already closed */
      }
      port = null;
      iframe?.remove();
      iframe = null;
      ready = false;
    };

    const startWatchdog = (gen: number): void => {
      lastPongAt = Date.now();
      pingTimer = window.setInterval(() => {
        if (disposed || gen !== generation || !core) return;
        if (Date.now() - lastPongAt > MODULEPACK_UNRESPONSIVE_MS) {
          showOverlay('unresponsive');
          return;
        }
        void core
          .ping(post)
          .then(() => {
            if (gen !== generation) return;
            lastPongAt = Date.now();
            if (overlayKind === 'unresponsive') clearOverlay();
          })
          .catch(() => undefined);
      }, MODULEPACK_PING_INTERVAL_MS);
    };

    const start = (): void => {
      if (disposed || unloaded) return;
      generation += 1;
      const gen = generation;
      teardownFrame();
      clearOverlay();
      showOverlay('loading');

      const frame = document.createElement('iframe');
      frame.className = 'ed-modulepack-frame';
      frame.title = mod.title[getLang()];
      // Opaque origin: scripts only. No same-origin, forms, popups, modals,
      // downloads or top navigation; no permissions policy features.
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.setAttribute('allow', '');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.src = `lmpack://${manifest.id}/?module=${encodeURIComponent(mod.id)}`;
      iframe = frame;

      const bridge = new ModulePackBridgeCore({
        permissions: options.permissions,
        settingsValues,
        storage:
          options.storage ??
          (async () => ({ ok: false, reason: 'unsupported' }) as ModulePackStorageResult),
        networkFetch:
          options.networkFetch ??
          (async () =>
            ({
              ok: false,
              reason: 'unsupported',
              message: 'network fetch is unavailable',
            }) as ModulePackNetworkFetchResult),
        files:
          options.files ??
          (async () =>
            ({
              ok: false,
              reason: 'unsupported',
              message: 'files are unavailable',
            }) as ModulePackFilesResult),
        folders:
          options.folders ??
          (async () =>
            ({
              ok: false,
              reason: 'unsupported',
              message: 'folders are unavailable',
            }) as ModulePackFoldersResult),
        secretsHas:
          options.secretsHas ??
          (async () =>
            ({
              ok: false,
              reason: 'unsupported',
              message: 'secrets are unavailable',
            }) as ModulePackSecretHasResult),
        isVisible: () => visible,
        isWindowFocused: () =>
          typeof document === 'undefined' || document.hasFocus(),
        // The dialog title names the pack, built here from the manifest
        // and locale; pack code cannot set or spoof it.
        fileDialogTitle: (op) =>
          t(
            op === 'open' ? 'modulepack.files.openTitle' : 'modulepack.files.saveTitle',
          ).replace('{name}', manifest.name[getLang()]),
        folderDialogTitle: () =>
          t('modulepack.folders.openTitle').replace('{name}', manifest.name[getLang()]),
        onLog: (level, message) => {
          const line = `[${storedId}] ${message}`;
          if (level === 'error') console.error(line);
          else console.warn(line);
        },
        onEvent: (method, params) => {
          if (disposed || gen !== generation) return;
          if (method === 'lifecycle.ready') {
            ready = true;
            if (readyTimer !== undefined) window.clearTimeout(readyTimer);
            readyTimer = undefined;
            clearOverlay();
            post(bridge.event('lifecycle.visible', { visible }));
          } else if (method === 'lifecycle.error') {
            const detail = typeof params['message'] === 'string' ? params['message'] : undefined;
            showOverlay('error', detail);
          } else if (method === 'input.keydown') {
            forwardKeydown(frame, params);
          }
        },
        onAbuse: () => {
          if (disposed || gen !== generation) return;
          teardownFrame();
          showOverlay('disconnected');
        },
      });
      core = bridge;

      // Once only: pack code calling location.reload() (or navigating to
      // another pack's shell) must not re-initialize the bridge.
      frame.addEventListener('load', () => {
        if (disposed || gen !== generation) return;
        const target = frame.contentWindow;
        if (!target) {
          showOverlay('error');
          return;
        }
        const channel = new MessageChannel();
        port = channel.port1;
        port.addEventListener('message', (event: MessageEvent) => {
          if (disposed || gen !== generation) return;
          const response = bridge.handleMessage(event.data);
          if (response instanceof Promise) {
            void response.then((resolved) => {
              if (!disposed && gen === generation) post(resolved);
            });
          } else if (response) {
            post(response);
          }
        });
        port.start();
        // Opaque origin: '*' is required; the SDK verifies event.source is
        // its parent and accepts init exactly once.
        target.postMessage(
          {
            type: 'lm:init',
            protocol: 1,
            packId: manifest.id,
            moduleId: mod.id,
            entry: mod.entry,
            lang: getLang(),
            theme: currentThemeTokens(),
          },
          '*',
          [channel.port2],
        );
        startWatchdog(gen);
        readyTimer = window.setTimeout(() => {
          if (!disposed && gen === generation && !ready) showOverlay('unresponsive');
        }, MODULEPACK_READY_TIMEOUT_MS);
      }, { once: true });

      root.append(frame);
    };

    const forwardKeydown = (frame: HTMLIFrameElement, params: Record<string, unknown>): void => {
      const code = params['code'];
      const key = params['key'];
      if (typeof code !== 'string' || code.length > 32) return;
      if (typeof key !== 'string' || key.length > 32) return;
      // Re-dispatch on the iframe element so the Screen key handler resolves
      // the owning area from the event target. Marked as forwarded so the
      // handler applies the untrusted-input rules (own area only,
      // allowlisted host commands only).
      const event = new KeyboardEvent('keydown', {
        code,
        key,
        ctrlKey: params['ctrlKey'] === true,
        altKey: params['altKey'] === true,
        shiftKey: params['shiftKey'] === true,
        metaKey: params['metaKey'] === true,
        bubbles: true,
        cancelable: true,
      });
      forwardedKeyEvents.add(event);
      frame.dispatchEvent(event);
    };

    const offSettings = ctx.settings.onChange(() => {
      if (core && ready) post(core.event('settings.changed', { values: settingsValues() }));
    });
    const offLang = onLangChange(() => {
      if (iframe) iframe.title = mod.title[getLang()];
      if (core && ready) post(core.event('lang.changed', { lang: getLang() }));
    });
    // Theme application mutates inline custom properties on <html>; forward
    // the resulting tokens without coupling the theme module to the runtime.
    if (typeof MutationObserver !== 'undefined') {
      let queued = false;
      themeObserver = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        queueMicrotask(() => {
          queued = false;
          if (!disposed && core && ready) {
            post(core.event('theme.changed', { tokens: currentThemeTokens() }));
          }
        });
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['style'],
      });
    }

    let unregisterLive: () => void = () => undefined;
    unregisterLive = registerLiveInstance(manifest.id, (reason) => {
      if (disposed || unloaded) return;
      unloaded = true;
      unregisterLive();
      generation += 1;
      teardownFrame();
      showOverlay('unloaded', reason);
    });

    start();

    const commands: Record<string, () => void> = {};
    for (const binding of keymapBindings) {
      const hostId = moduleHostCommandId(storedId, binding.command);
      commands[hostId] = () => {
        if (!core || disposed) return;
        const event = core.invokeCommand(binding.command, (message) =>
          console.warn(`[${storedId}] ${message}`),
        );
        if (event) post(event);
      };
    }

    return {
      el: root,
      commands,
      onVisibilityChange: (next: boolean) => {
        visible = next;
        if (core && ready) post(core.event('lifecycle.visible', { visible: next }));
      },
      dispose: () => {
        disposed = true;
        generation += 1;
        unregisterLive();
        offSettings();
        offLang();
        themeObserver?.disconnect();
        themeObserver = null;
        teardownFrame();
        clearOverlay();
        root.remove();
      },
    };
  };
}
