// M4b fixture, narrowed module: declares only `storage`, so network.fetch
// and secrets.has must be permission-denied even though the pack is granted
// network + secrets, while storage keeps working.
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
    await api.storage.set('count', 2);
    storage = (await api.storage.get('count')) === 2 ? 'ok' : 'mismatch';
  } catch (error) {
    storage = error.code || 'unknown';
  }
  api.root.dataset.state = 'quiet-ran';
  api.root.textContent = `quiet-ran has=${has} fetch=${fetch} storage=${storage}`;
}
