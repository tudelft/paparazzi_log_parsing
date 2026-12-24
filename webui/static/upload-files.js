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

  // ---- A folder of showDirectoryPicker()

  async function addFolder(folder, prefix, items) {
    for await (const child of folder.values()) {
      const path = prefix + child.name;
      if (child.kind === 'directory') await addFolder(child, `${path}/`, items);
      else if (child.kind === 'file') items.push({file: await child.getFile(), path});
      if (items.length && items.length % 40 === 0) await showCount(items);
    }
  }

  async function fromFolder(folder) {
    const items = [];
    UploadStatus.showPreparing(0);
    await addFolder(folder, `${folder.name}/`, items);
    return items;
  }

  // ---- Dropped files and folders

  const fileOf = entry => new Promise((resolve, reject) => entry.file(resolve, reject));
  const nextEntries = reader => new Promise((resolve, reject) => reader.readEntries(resolve, reject));

  async function addEntry(entry, prefix, items) {
    const path = prefix + entry.name;
    if (entry.isFile) {
      items.push({file: await fileOf(entry), path});
      if (items.length % 40 === 0) await showCount(items);
      return;
    }
    const reader = entry.createReader();
    // a reader gives a folder in parts, an empty one at the end
    for (let entries = await nextEntries(reader); entries.length; entries = await nextEntries(reader)) {
      for (const child of entries) await addEntry(child, `${path}/`, items);
    }
  }

  async function fromDrop({dataTransfer}) {
    // Before anything that waits: the browser empties dataTransfer after the event
    const entries = [...(dataTransfer?.items || [])].map(item => item.webkitGetAsEntry?.()).filter(Boolean);
    const files = entries.length ? [] : [...(dataTransfer?.files || [])];
    const items = [];
    UploadStatus.showPreparing(0);
    for (const entry of entries) await addEntry(entry, '', items);
    for (const file of files) items.push({file, path: file.name});
    return items;
  }

  return {fromDrop, fromFolder, fromInput, letPageDraw};
})();
