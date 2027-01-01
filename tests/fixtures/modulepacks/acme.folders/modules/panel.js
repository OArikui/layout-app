/* global document */
// M4c e2e fixture: a button drives api.folders so the test can stub the
// native directory dialog in main between clicks. Results land in
// #fixture-folders-result.
export async function activate(api) {
  const root = api.root;
  root.dataset.state = 'activated';
  const out = document.createElement('div');
  out.id = 'fixture-folders-result';
  out.textContent = 'ready';
  root.append(out);

  const openButton = document.createElement('button');
  openButton.id = 'fixture-folders-open';
  openButton.textContent = 'open';
  openButton.addEventListener('click', () => {
    void (async () => {
      out.textContent = 'open=running';
      try {
        const opened = await api.folders.open();
        if (opened === null) {
          out.textContent = 'open=cancelled';
          return;
        }
        const entries = await api.folders.list(opened.handle);
        const listing = entries.map((entry) => `${entry.name}:${entry.kind}`).join(',');
        const read = await api.folders.readText(opened.handle, 'notes.txt');
        await api.folders.release(opened.handle);
        out.textContent = `open=name=${opened.name} entries=${listing} text=${read.text.trim()}`;
      } catch (error) {
        out.textContent = `open=error code=${error.code || 'unknown'}`;
      }
    })();
  });
  root.append(openButton);
}
