/* global document */
// M3c-2 e2e fixture: increments a persisted counter on every activation and
// round-trips a ~200 KiB string through storage.set/get (bridge response
// size check). The counter set happens last so a test can close the app
// immediately after seeing the result, inside the debounce window.
export async function activate(api) {
  const root = api.root;
  root.dataset.state = 'activated';
  const out = document.createElement('div');
  out.id = 'fixture-storage-result';
  root.append(out);
  try {
    const big = 'x'.repeat(200 * 1024);
    await api.storage.set('big', big);
    const roundTripped = await api.storage.get('big');
    const bigOk = roundTripped === big ? 'big=ok' : 'big=mismatch';
    const previous = await api.storage.get('count');
    const next = (typeof previous === 'number' ? previous : 0) + 1;
    await api.storage.set('count', next);
    const keys = await api.storage.keys();
    out.textContent = `count=${next} keys=${keys.join(',')} ${bigOk}`;
  } catch (error) {
    out.textContent = `storage=denied code=${error.code || 'unknown'}`;
  }
  // No network permission declared: the bridge must deny this (M3c-4 e2e).
  const net = document.createElement('div');
  net.id = 'fixture-network-result';
  root.append(net);
  try {
    await api.network.fetch('https://api.example.com/');
    net.textContent = 'network=allowed';
  } catch (error) {
    net.textContent = `network=${error.code || 'unknown'}`;
  }
}
