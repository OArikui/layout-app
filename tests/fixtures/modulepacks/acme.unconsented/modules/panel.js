// Must never run without consent; the e2e asserts this marker never appears.
export function activate(api) {
  api.root.dataset.state = 'unconsented-ran';
  api.root.textContent = 'unconsented-ran';
}
