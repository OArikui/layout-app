/* global document */
// M3c-5 e2e fixture: buttons drive api.files so the test can stub the
// native dialogs in main between clicks. Results land in #fixture-files-result.
export async function activate(api) {
  const root = api.root;
  root.dataset.state = 'activated';
  const out = document.createElement('div');
  out.id = 'fixture-files-result';
  out.textContent = 'ready';
  root.append(out);

  const report = async (label, run) => {
    out.textContent = `${label}=running`;
    try {
      out.textContent = `${label}=${await run()}`;
    } catch (error) {
      out.textContent = `${label}=error code=${error.code || 'unknown'}`;
    }
  };

  const openButton = document.createElement('button');
  openButton.id = 'fixture-files-open';
  openButton.textContent = 'open';
  openButton.addEventListener('click', () => {
    void report('open', async () => {
      const opened = await api.files.open({
        accept: [{ description: 'Text', extensions: ['txt'] }],
      });
      if (opened === null) return 'cancelled';
      const read = await api.files.readText(opened.handle);
      await api.files.release(opened.handle);
      return `name=${opened.name} text=${read.text.trim()}`;
    });
  });
  root.append(openButton);

  const saveButton = document.createElement('button');
  saveButton.id = 'fixture-files-save';
  saveButton.textContent = 'save';
  saveButton.addEventListener('click', () => {
    void report('save', async () => {
      const saved = await api.files.save({ suggestedName: 'out.txt' });
      if (saved === null) return 'cancelled';
      await api.files.writeText(saved.handle, 'written by fixture\n');
      await api.files.release(saved.handle);
      return `name=${saved.name}`;
    });
  });
  root.append(saveButton);
}
