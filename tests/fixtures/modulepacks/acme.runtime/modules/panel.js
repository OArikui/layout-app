/* global window, document, fetch */
// M3b-2 e2e fixture: renders bridge/security probe results into the DOM so
// the host-side test can assert them through the sandboxed iframe.
import { helperMarker } from './helper.js';

export async function activate(api) {
  const root = api.root;
  root.dataset.state = 'activated';
  root.dataset.helper = helperMarker;
  root.dataset.lang = api.lang;
  root.dataset.themeBg = api.theme.bg || '';

  const title = document.createElement('div');
  title.id = 'fixture-title';
  title.textContent = 'runtime-fixture';
  root.append(title);

  const count = document.createElement('div');
  count.id = 'fixture-count';
  count.textContent = '0';
  root.append(count);
  let toggles = 0;
  await api.commands.register('toggle', () => {
    toggles += 1;
    count.textContent = String(toggles);
  });

  const settings = document.createElement('div');
  settings.id = 'fixture-settings';
  root.append(settings);
  const renderSettings = (values) => {
    settings.textContent = `wrap=${String(values.wrap)}`;
  };
  renderSettings(await api.settings.get());
  api.settings.onChange(renderSettings);

  const probe = document.createElement('div');
  probe.id = 'fixture-probe';
  root.append(probe);
  const results = {};
  results.layoutHost = typeof window.layoutHost;
  try {
    void window.parent.document;
    results.parentDocument = 'readable';
  } catch {
    results.parentDocument = 'throws';
  }
  try {
    void window.localStorage;
    results.localStorage = 'readable';
  } catch {
    results.localStorage = 'throws';
  }
  // Inline script without the shell nonce must be blocked by CSP.
  const inline = document.createElement('script');
  inline.textContent = 'window.__lmInlineRan = true;';
  document.body.append(inline);
  results.inlineScript = window.__lmInlineRan === true ? 'ran' : 'blocked';
  try {
    await fetch('https://example.com/');
    results.fetch = 'ok';
  } catch {
    results.fetch = 'blocked';
  }
  try {
    await fetch('lmpack://acme.limited/modules/panel.js');
    results.crossPackFetch = 'ok';
  } catch {
    results.crossPackFetch = 'blocked';
  }
  try {
    await import('lmpack://acme.limited/modules/panel.js');
    results.crossPackImport = 'ok';
  } catch {
    results.crossPackImport = 'blocked';
  }
  probe.textContent = Object.entries(results)
    .map(([key, value]) => `${key}=${value}`)
    .join(' ');
  root.dataset.probeDone = 'true';
  await api.log.info('fixture activated');
}
