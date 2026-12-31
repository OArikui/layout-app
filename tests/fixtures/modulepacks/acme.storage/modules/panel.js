/* global document */
// M3c-2 e2e fixture: increments a persisted counter on every activation.
export async function activate(api) {
  const root = api.root;
  root.dataset.state = 'activated';
  const out = document.createElement('div');
  out.id = 'fixture-storage-result';
  root.append(out);
  try {
    const previous = await api.storage.get('count');
    const next = (typeof previous === 'number' ? previous : 0) + 1;
    await api.storage.set('count', next);
    const keys = await api.storage.keys();
    out.textContent = `count=${next} keys=${keys.join(',')}`;
  } catch (error) {
    out.textContent = `storage=denied code=${error.code || 'unknown'}`;
  }
}
