// M4a-1 fixture: declares a secret bound to api.example.com. The pack never
// receives the value; storage/consent/settings are exercised by e2e only.
export function activate(api) {
  api.root.dataset.state = 'secrets-ran';
  api.root.textContent = 'secrets-ran';
}
