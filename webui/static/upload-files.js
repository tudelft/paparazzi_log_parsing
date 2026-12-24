// The files for the Upload dialog: chosen, from a folder, or dropped on the page. Every function gives a list of
// {file, path}; path is the name with the folders in front of it (2026-05-01/one.data).
// From upload-status.js: UploadStatus.
window.UploadFiles = (() => {
  // Lets the browser draw and answer clicks between long lists of files
  const letPageDraw = () => new Promise(resolve => setTimeout(resolve, 0));

  async function showCount(items) {
    UploadStatus.showPreparing(items.length);
    await letPageDraw();
  }

  // The files of an <input type="file">
  async function fromInput(files, pathOf) {
    const items = [];
    const total = files.length;
    UploadStatus.showPreparing(0, total);
    for (let index = 0; index < total; index++) {
      items.push({file: files[index], path: pathOf(files[index])});
      if (index % 32 === 0) {
        UploadStatus.showPreparing(index + 1, total);
        await letPageDraw();
      }
    }
    return items;
  }

  // ---- Files and folders that the browser cannot read: the others still go on

  // Reads one file or folder; adds its path to unreadablePaths when that fails
  async function tryRead(path, unreadablePaths, read) {
    try {
      await read();
    } catch (error) {
      unreadablePaths.push(path);
    }
  }

  // Notes them; gives the items without the .log of an unreadable .data, which would be sent as a log of its own
  function withoutUnreadable(items, unreadablePaths) {
    const missingLogs = new Set();
    for (const path of unreadablePaths) {
      UploadStatus.noteError('error', `${path} — cannot be read`);
      if (/\.data$/i.test(path)) missingLogs.add(path.toLowerCase().replace(/\.data$/, '.log'));
    }
    return items.filter(({path}) => {
      if (!missingLogs.has(path.toLowerCase())) return true;
      UploadStatus.noteError('skipped', `${path} — its .data file cannot be read`);
      return false;
    });
  }

  // ---- A folder of showDirectoryPicker()

  async function addFolder(folder, path, items, unreadablePaths) {
    await tryRead(path, unreadablePaths, async () => {
      for await (const child of folder.values()) {
        await addChild(child, `${path}/${child.name}`, items, unreadablePaths);
        if (items.length && items.length % 40 === 0) await showCount(items);
      }
    });
  }

  async function addChild(child, path, items, unreadablePaths) {
    if (child.kind === 'directory') await addFolder(child, path, items, unreadablePaths);
    if (child.kind !== 'file') return;
    await tryRead(path, unreadablePaths, async () => items.push({file: await child.getFile(), path}));
  }

  async function fromFolder(folder) {
    const items = [], unreadablePaths = [];
    UploadStatus.showPreparing(0);
    await addFolder(folder, folder.name, items, unreadablePaths);
    return withoutUnreadable(items, unreadablePaths);
  }

  // ---- Dropped files and folders

  const fileOf = entry => new Promise((resolve, reject) => entry.file(resolve, reject));
  const nextEntries = reader => new Promise((resolve, reject) => reader.readEntries(resolve, reject));

  async function addEntry(entry, path, items, unreadablePaths) {
    await tryRead(path, unreadablePaths, async () => {
      if (entry.isFile) {
        items.push({file: await fileOf(entry), path});
        if (items.length % 40 === 0) await showCount(items);
        return;
      }
      const reader = entry.createReader();
      // a reader gives a folder in parts, an empty one at the end
      for (let entries = await nextEntries(reader); entries.length; entries = await nextEntries(reader)) {
        for (const child of entries) await addEntry(child, `${path}/${child.name}`, items, unreadablePaths);
      }
    });
  }

  // drop: of HeaderActions.takeDrop()
  async function fromDrop({entries, files}) {
    const items = [], unreadablePaths = [];
    UploadStatus.showPreparing(0);
    for (const entry of entries) await addEntry(entry, entry.name, items, unreadablePaths);
    for (const file of files) items.push({file, path: file.name});
    return withoutUnreadable(items, unreadablePaths);
  }

  return {fromDrop, fromFolder, fromInput, letPageDraw};
})();
