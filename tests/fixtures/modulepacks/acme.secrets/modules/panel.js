/* global document */
// M4a-1/M4a-2 fixture: declares a secret bound to api.example.com (the
// network grant also covers other.example.com, which must never receive
// the secret). The pack never receives the value; it reports presence and
// fetch outcomes only, and a button re-runs the checks after the user sets
// the secret in Settings.
export function activate(api) {
  const auth = { secret: 'api_key', header: 'Authorization', prefix: 'Bearer ' };
  const outcome = async (promise) => {
    try {
      const res = await promise;
      return String(res.status);
    } catch (error) {
      return error.code || 'unknown';
    }
  };
  const status = document.createElement('div');
  status.id = 'secrets-status';
  const button = document.createElement('button');
  button.id = 'secrets-rerun';
  button.textContent = 'rerun';
  api.root.append(status, button);

  const run = async () => {
    const has = await api.secrets.has('api_key').catch((error) => error.code || 'unknown');
    const fetch = await outcome(api.network.fetch('https://api.example.com/echo', { auth }));
    const other = await outcome(api.network.fetch('https://other.example.com/echo', { auth }));
    const redirect = await outcome(api.network.fetch('https://api.example.com/redirect', { auth }));
    const hasNope = await api.secrets
      .has('nope')
      .then((value) => String(value))
      .catch((error) => error.code || 'unknown');
    api.root.dataset.state = 'secrets-ran';
    status.textContent =
      `secrets-ran has=${String(has)} fetch=${fetch} other=${other} ` +
      `redirect=${redirect} hasNope=${hasNope}`;
  };
  button.addEventListener('click', () => {
    void run();
  });
  void run();
}
