// M4b fixture, inheriting module: no `permissions` of its own, so it may use
// every pack permission. It reports secrets.has, a fetch to an undeclared
// host (main must answer host-not-allowed, proving the call reached main),
// and a storage round-trip. No secret is set, so has is false.
export async function activate(api) {
  const outcome = async (promise) => {
    try {
      const value = await promise;
      return String(value?.status ?? value);
    } catch (error) {
      return error.code || 'unknown';
    }
  };
  const has = await outcome(api.secrets.has('api_key'));
  const fetch = await outcome(api.network.fetch('https://undeclared.example.com/'));
  let storage;
  try {
    await api.storage.set('count', 1);
    storage = (await api.storage.get('count')) === 1 ? 'ok' : 'mismatch';
  } catch (error) {
    storage = error.code || 'unknown';
  }
  api.root.dataset.state = 'panel-ran';
  api.root.textContent = `panel-ran has=${has} fetch=${fetch} storage=${storage}`;
}
