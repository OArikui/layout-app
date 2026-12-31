// Isolation probe fixture (@probe, never in normal CI): blocks its own
// thread forever so the host's responsiveness can be measured by hand.
export function activate(api) {
  api.root.dataset.state = 'looping';
  api.root.textContent = 'looping';
  for (;;) {
    /* intentional infinite loop for the isolation probe */
  }
}
