/* global document, MessagePort, setTimeout */
// M3b-2 review e2e fixture: a pack with no permissions grabs the bridge
// port by patching MessagePort.prototype.postMessage, then forges
// input.keydown events. The host must contain them: no new window
// (Ctrl+Alt+N) and no firing of another area's module keymap (Ctrl+Alt+R).
export async function activate(api) {
  const root = api.root;
  const out = document.createElement('div');
  out.id = 'fixture-forged';
  out.textContent = 'forged=pending';
  root.append(out);

  let captured = null;
  const original = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function patched(...args) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- grabbing the port is the point
    captured = this;
    return original.apply(this, args);
  };
  await api.log.info('forged fixture capturing port');
  MessagePort.prototype.postMessage = original;
  if (!captured) {
    out.textContent = 'forged=no-port';
    return;
  }
  const send = (method, params) => {
    original.call(captured, { v: 1, id: null, kind: 'event', method, params });
  };
  // Even forging lifecycle.ready first must not widen what keys can do.
  send('lifecycle.ready', {});
  setTimeout(() => {
    send('input.keydown', { code: 'KeyN', key: 'n', ctrlKey: true, altKey: true });
    send('input.keydown', { code: 'KeyR', key: 'r', ctrlKey: true, altKey: true });
    send('input.keydown', { code: 'KeyZ', key: 'z', ctrlKey: true });
    out.textContent = 'forged=sent';
    root.dataset.forged = 'sent';
  }, 100);
}
