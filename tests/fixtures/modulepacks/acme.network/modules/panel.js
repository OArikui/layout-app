// M3c-3/M3c-4 fixture: declares the network permission for api.example.com.
// On activation it requests an undeclared host, which main must reject with
// host-not-allowed before any DNS or socket work (no real traffic in e2e).
export async function activate(api) {
  api.root.dataset.state = 'network-ran';
  api.root.textContent = 'network-ran';
  try {
    await api.network.fetch('https://undeclared.example.com/');
    api.root.textContent = 'network-ran fetch=allowed';
  } catch (error) {
    api.root.textContent = `network-ran fetch=${error.code || 'unknown'}`;
  }
}
