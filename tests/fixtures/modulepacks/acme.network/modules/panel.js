// M3c-3 fixture: declares the network permission but performs no traffic
// (there is no network API yet). The marker proves execution after consent.
export function activate(api) {
  api.root.dataset.state = 'network-ran';
  api.root.textContent = 'network-ran';
}
