/* global window, document, URL */
/**
 * Module pack SDK (bridge protocol v1), embedded inline in the lmpack://
 * shell by the main process. Runs inside the sandboxed iframe (opaque
 * origin, no allow-same-origin). Exposes nothing globally: the module only
 * receives the `api` object passed to its `activate(api)` export.
 */
(() => {
  'use strict';

  let port = null;
  let nextId = 1;
  const pending = new Map();
  const commandHandlers = new Map();
  const settingsListeners = new Set();
  const themeListeners = new Set();
  const langListeners = new Set();
  const visibilityListeners = new Set();
  const disposeListeners = new Set();
  let deactivate = null;
  let disposed = false;

  const tokenMeta = document.querySelector('meta[name="lm-token"]');
  const packToken = tokenMeta ? tokenMeta.getAttribute('content') || '' : '';

  const api = {
    packId: '',
    moduleId: '',
    lang: 'ja',
    root: null,
    theme: {},
    /**
     * URL for a declared asset of this pack (images, CSS, data). Asset URLs
     * carry a per-launch token; always build them through here instead of
     * hard-coding `lmpack://` URLs.
     */
    assetUrl(path) {
      if (!isSafeEntryPath(path)) throw new Error(`invalid asset path: ${String(path)}`);
      return new URL(`/${packToken}/${path}`, window.location.href).href;
    },
    commands: {
      register(id, handler) {
        if (typeof handler !== 'function') {
          return Promise.reject(new Error('command handler must be a function'));
        }
        commandHandlers.set(id, handler);
        return request('commands.register', { id }).catch((error) => {
          commandHandlers.delete(id);
          throw error;
        });
      },
      unregister(id) {
        commandHandlers.delete(id);
        return request('commands.unregister', { id });
      },
    },
    settings: {
      get() {
        return request('settings.get', {});
      },
      onChange(listener) {
        settingsListeners.add(listener);
        return () => settingsListeners.delete(listener);
      },
    },
    storage: {
      get(key) {
        return request('storage.get', { key });
      },
      set(key, value) {
        return request('storage.set', { key, value });
      },
      remove(key) {
        return request('storage.remove', { key });
      },
      keys() {
        return request('storage.keys', {});
      },
    },
    network: {
      fetch(url, init) {
        const options = init || {};
        const params = { url };
        if (options.method !== undefined) params.method = options.method;
        if (options.headers !== undefined) params.headers = options.headers;
        if (options.body !== undefined) params.body = options.body;
        if (options.timeoutMs !== undefined) params.timeoutMs = options.timeoutMs;
        // Secret injection (M4a-2): only the declared id, header name and
        // optional prefix cross the bridge; main adds the value itself.
        if (options.auth !== undefined) params.auth = options.auth;
        // The bridge timeout must outlast the fetch timeout (up to 60s).
        const waitMs = (typeof params.timeoutMs === 'number' ? params.timeoutMs : 30000) + 5000;
        return request('network.fetch', params, waitMs).then((result) => ({
          status: result.status,
          ok: result.status >= 200 && result.status < 300,
          statusText: result.statusText,
          headers: result.headers,
          body: result.body,
          url: result.url,
          json() {
            return JSON.parse(result.body);
          },
        }));
      },
    },
    secrets: {
      // Presence only; there is deliberately no method that returns a
      // value. Inject with network.fetch `auth` instead.
      has(id) {
        return request('secrets.has', { id });
      },
    },
    files: {
      // User-chosen files only: the host runs the native dialog and
      // returns an opaque handle; a path is never exposed. The request
      // timeout is 10 minutes because a human is picking the file.
      open(options) {
        const params = {};
        if (options && options.accept !== undefined) params.accept = options.accept;
        return request('files.open', params, 600000);
      },
      save(options) {
        const params = {};
        if (options && options.suggestedName !== undefined) {
          params.suggestedName = options.suggestedName;
        }
        if (options && options.accept !== undefined) params.accept = options.accept;
        return request('files.save', params, 600000);
      },
      readText(handle) {
        return request('files.readText', { handle });
      },
      writeText(handle, text) {
        return request('files.writeText', { handle, text }).then(() => undefined);
      },
      release(handle) {
        return request('files.release', { handle }).then(() => undefined);
      },
    },
    folders: {
      // User-chosen folder only (read-only): the host runs the native
      // directory dialog and returns an opaque handle; entries are then
      // addressed by relative path. The request timeout is 10 minutes
      // because a human is picking the folder.
      open() {
        return request('folders.open', {}, 600000);
      },
      list(handle, options) {
        const params = { handle };
        if (options && options.path !== undefined) params.path = options.path;
        return request('folders.list', params);
      },
      readText(handle, path) {
        return request('folders.readText', { handle, path });
      },
      release(handle) {
        return request('folders.release', { handle }).then(() => undefined);
      },
    },
    log: {
      write(level, message) {
        return request('log.write', { level, message: String(message).slice(0, 1024) });
      },
      debug(message) {
        return api.log.write('debug', message);
      },
      info(message) {
        return api.log.write('info', message);
      },
      warn(message) {
        return api.log.write('warn', message);
      },
      error(message) {
        return api.log.write('error', message);
      },
    },
    onThemeChange(listener) {
      themeListeners.add(listener);
      return () => themeListeners.delete(listener);
    },
    onLangChange(listener) {
      langListeners.add(listener);
      return () => langListeners.delete(listener);
    },
    onVisibilityChange(listener) {
      visibilityListeners.add(listener);
      return () => visibilityListeners.delete(listener);
    },
    onDispose(listener) {
      disposeListeners.add(listener);
      return () => disposeListeners.delete(listener);
    },
  };

  function send(message) {
    if (port && !disposed) port.postMessage(message);
  }

  function request(method, params, timeoutMs) {
    if (!port || disposed) {
      const error = new Error('bridge disposed');
      error.code = 'disposed';
      return Promise.reject(error);
    }
    const id = nextId;
    nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        pending.delete(id);
        const error = new Error(`request timed out: ${method}`);
        error.code = 'timeout';
        reject(error);
      }, timeoutMs === undefined ? 10000 : timeoutMs);
      pending.set(id, { resolve, reject, timer });
      send({ v: 1, id, kind: 'request', method, params });
    });
  }

  function sendEvent(method, params) {
    send({ v: 1, id: null, kind: 'event', method, params });
  }

  function applyTheme(tokens) {
    if (!tokens || typeof tokens !== 'object') return;
    const clean = {};
    for (const [name, value] of Object.entries(tokens)) {
      if (!/^[a-z][a-z0-9-]*$/.test(name)) continue;
      if (typeof value !== 'string' || value.length > 128) continue;
      clean[name] = value;
      document.documentElement.style.setProperty(`--lm-${name}`, value);
    }
    api.theme = clean;
  }

  function notify(listeners, arg) {
    for (const listener of [...listeners]) {
      try {
        listener(arg);
      } catch {
        /* A module listener must not break the bridge. */
      }
    }
  }

  function onPortMessage(event) {
    const message = event.data;
    if (!message || typeof message !== 'object' || message.v !== 1) return;
    if (message.kind === 'response') {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      window.clearTimeout(entry.timer);
      if (message.error) {
        const error = new Error(message.error.message || 'bridge error');
        error.code = message.error.code || 'internal';
        entry.reject(error);
      } else {
        entry.resolve(message.result === undefined ? null : message.result);
      }
      return;
    }
    if (message.kind === 'request') {
      // The only host -> module request in v1 is the watchdog ping.
      if (message.method === 'lifecycle.ping') {
        send({ v: 1, id: message.id, kind: 'response', method: message.method, result: null });
      } else {
        send({
          v: 1,
          id: message.id,
          kind: 'response',
          method: String(message.method || 'unknown'),
          error: { code: 'unknown-method', message: 'unknown method' },
        });
      }
      return;
    }
    if (message.kind !== 'event') return;
    const params = message.params || {};
    switch (message.method) {
      case 'command.invoke': {
        const handler = commandHandlers.get(params.id);
        if (handler) {
          try {
            const result = handler();
            if (result && typeof result.catch === 'function') {
              result.catch((error) => {
                void api.log.error(`command "${params.id}" failed: ${String(error)}`);
              });
            }
          } catch (error) {
            void api.log.error(`command "${params.id}" failed: ${String(error)}`);
          }
        }
        break;
      }
      case 'settings.changed':
        notify(settingsListeners, params.values || {});
        break;
      case 'theme.changed':
        applyTheme(params.tokens || {});
        notify(themeListeners, api.theme);
        break;
      case 'lang.changed':
        if (params.lang === 'ja' || params.lang === 'en') {
          api.lang = params.lang;
          document.documentElement.lang = params.lang;
          notify(langListeners, params.lang);
        }
        break;
      case 'lifecycle.visible':
        notify(visibilityListeners, params.visible === true);
        break;
      case 'lifecycle.dispose': {
        notify(disposeListeners, undefined);
        if (deactivate) {
          try {
            const result = deactivate();
            if (result && typeof result.catch === 'function') result.catch(() => undefined);
          } catch {
            /* Dispose is best-effort. */
          }
        }
        disposed = true;
        if (port) port.close();
        break;
      }
      default:
        break;
    }
  }

  // Forward keys the module did not handle so host shortcuts (maximize,
  // editor switching, this module's own keymap) keep working while the
  // iframe has focus. IME composition and text entry are never forwarded
  // as plain keys.
  window.addEventListener('keydown', (event) => {
    if (disposed || event.defaultPrevented || event.isComposing) return;
    const target = event.target;
    const typing =
      target &&
      (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || ''));
    if (
      typing &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey &&
      !/^F\d+$/.test(event.code || '')
    ) {
      return;
    }
    sendEvent('input.keydown', {
      code: String(event.code || '').slice(0, 32),
      key: String(event.key || '').slice(0, 32),
      ctrlKey: event.ctrlKey === true,
      altKey: event.altKey === true,
      shiftKey: event.shiftKey === true,
      metaKey: event.metaKey === true,
    });
  });

  function isSafeEntryPath(value) {
    return (
      typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 200 &&
      !value.startsWith('/') &&
      !value.includes('\\') &&
      !value.includes(':') &&
      value.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
    );
  }

  let initialized = false;
  window.addEventListener('message', (event) => {
    if (initialized) return;
    // Only the host window may initialize us, exactly once. The origin is
    // opaque (sandboxed), so source identity is the check that matters.
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type !== 'lm:init' || data.protocol !== 1) return;
    if (!event.ports || event.ports.length !== 1) return;
    if (typeof data.packId !== 'string' || typeof data.moduleId !== 'string') return;
    // The host sends a manifest entry path (pack-relative, no scheme).
    if (!isSafeEntryPath(data.entry)) return;
    initialized = true;
    port = event.ports[0];
    port.addEventListener('message', onPortMessage);
    port.start();
    api.packId = data.packId;
    api.moduleId = data.moduleId;
    if (data.lang === 'ja' || data.lang === 'en') {
      api.lang = data.lang;
      document.documentElement.lang = data.lang;
    }
    api.root = document.getElementById('lm-root');
    applyTheme(data.theme || {});

    const entryUrl = new URL(`/${packToken}/${data.entry}`, window.location.href).href;
    import(entryUrl)
      .then(async (mod) => {
        if (!mod || typeof mod.activate !== 'function') {
          throw new Error('module entry must export activate(api)');
        }
        if (typeof mod.deactivate === 'function') deactivate = mod.deactivate;
        await mod.activate(api);
        sendEvent('lifecycle.ready', {});
      })
      .catch((error) => {
        const text = error instanceof Error ? error.message : String(error);
        sendEvent('lifecycle.error', { message: text.slice(0, 512) });
        void api.log.error(`activate failed: ${text}`).catch(() => undefined);
      });
  });
})();
