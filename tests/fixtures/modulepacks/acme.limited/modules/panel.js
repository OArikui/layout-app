/* global document */
// M3b-2 e2e fixture: consented for `commands` only. Reading settings must
// be denied by the bridge with `permission-denied`.
export async function activate(api) {
  const root = api.root;
  root.dataset.state = 'activated';
  const out = document.createElement('div');
  out.id = 'fixture-settings-result';
  root.append(out);
  try {
    const values = await api.settings.get();
    out.textContent = `settings=ok wrap=${String(values.wrap)}`;
  } catch (error) {
    out.textContent = `settings=denied code=${error.code || 'unknown'}`;
  }
  const storageOut = document.createElement('div');
  storageOut.id = 'fixture-storage-result';
  root.append(storageOut);
  try {
    await api.storage.set('count', 1);
    storageOut.textContent = 'storage=ok';
  } catch (error) {
    storageOut.textContent = `storage=denied code=${error.code || 'unknown'}`;
  }
  const filesOut = document.createElement('div');
  filesOut.id = 'fixture-files-result';
  root.append(filesOut);
  try {
    await api.files.open();
    filesOut.textContent = 'files=ok';
  } catch (error) {
    filesOut.textContent = `files=denied code=${error.code || 'unknown'}`;
  }
  const foldersOut = document.createElement('div');
  foldersOut.id = 'fixture-folders-result';
  root.append(foldersOut);
  try {
    await api.folders.open();
    foldersOut.textContent = 'folders=ok';
  } catch (error) {
    foldersOut.textContent = `folders=denied code=${error.code || 'unknown'}`;
  }
}
