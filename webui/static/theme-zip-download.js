// ZIP download of whole logs, flights and paper records, optionally with their attachments (GET /api/downloads/zip),
// or the MATLAB export with the attachments. Attachments can be gigabytes of video, so the menus show the size first
// (GET /api/downloads). selection: {logs: [ids], flights: [ids], records: [ids]}; see TECHNICAL.md, "ZIP downloads".
// From theme-base.js: fmtBytes(). From theme-zip-menu.js: ZipMenu.
window.zipDownload = (() => {
  const SIZES_KEPT_MS = 60e3;  // pages re-render often; sizes are fetched again after a minute
  const sizeRequests = new Map();  // query -> {at, promise}

  function readSizes(selection) {
    const query = ZipMenu.query(selection);
    const last = sizeRequests.get(query);
    if (last && Date.now() - last.at < SIZES_KEPT_MS) return last.promise;
    const promise = fetch('/api/downloads?' + query)
      .then(response => response.ok ? response.json() : null)
      .catch(() => null);
    sizeRequests.set(query, {at: Date.now(), promise});
    return promise;
  }

  // The menu's key and the sizes (null when these entries cannot be downloaded); undefined when the menu can stay as
  // it is or its place on the page changed meanwhile
  async function prepare(element, selection, kind, matlabKey) {
    const key = `${kind}|${ZipMenu.query(selection)}|${JSON.stringify(matlabKey ?? null)}`;
    if (element.zipState?.key === key && element.innerHTML) return undefined;
    element.zipState = null;
    element.dataset.pending = key;
    const sizes = await readSizes(selection);
    if (element.dataset.pending !== key || !element.isConnected) return undefined;
    return {key, sizes};
  }

  const post = (url, body) => fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });

  // "With attachments ▾" beside a log's own Download button: the original log or (hasMatlab) its MATLAB export,
  // each with the attachments of the log and its flights; nothing when there are none.
  async function button(element, selection, hasMatlab = false) {
    if (!element) return;
    const prepared = await prepare(element, selection, 'log', hasMatlab);
    if (!prepared) return;
    const {key, sizes} = prepared;
    if (!sizes?.attachments) {
      element.innerHTML = '';
      return;
    }
    const attachments = `${ZipMenu.plural(sizes.attachments, 'attachment')} (${fmtBytes(sizes.attachment_bytes)})`;
    const matlab = {
      tip: 'The MATLAB export of the whole log (as MATLAB ▾, Whole log) with the attachments',
      start: () => post(`/api/logs/${selection.logs[0]}/matlab`, {scope: 'log'}),
    };
    element.zipState = {
      key,
      selection,
      sizes,
      label: 'With attachments ▾',
      buttonClass: 'sec',
      title: `The log with ${attachments} of the log and its flights, as one .zip`,
      matlab: hasMatlab && matlab,
    };
    ZipMenu.render(element);
  }

  // Why the MATLAB export of the ticked entries is not possible, or ''
  function matlabProblem(entries) {
    if (entries === null) return 'MATLAB of a log without flights: use MATLAB ▾ on that log';
    return entries?.length ? '' : 'None of the ticked flights has a Paparazzi SD or GCS log';
  }

  // Download ▾ for a selection: the logs only, the logs with their attachments, or (selection.matlab: the logbook's
  // MATLAB entries, see MatlabExport.bulkButton; null when the selection has logs without flights) the .mat exports
  // with them.
  async function menu(element, selection) {
    if (!ZipMenu.query(selection)) {
      element.innerHTML = '';
      element.zipState = null;
      return;
    }
    if (!element.innerHTML) element.innerHTML = '<button type="button" disabled>Download ▾</button>';
    const prepared = await prepare(element, selection, 'selection', selection.matlab);
    if (!prepared) return;
    const {key, sizes} = prepared;
    if (!sizes) {
      element.innerHTML = '<button type="button" disabled '
        + 'title="These entries cannot be downloaded">Download ▾</button>';
      return;
    }
    const matlab = {
      problem: matlabProblem(selection.matlab),
      tip: 'The .mat exports of the ticked flights (one per log, as MATLAB ▾) with the files attached to them, '
        + 'their logs and paper records',
      start: () => post('/api/matlab-bulk', {entries: selection.matlab}),
    };
    element.zipState = {
      key,
      selection,
      sizes,
      label: 'Download ▾',
      buttonClass: '',
      hasLogsOnly: true,
      title: 'Download the logs of the ticked entries as one .zip',
      matlab: 'matlab' in selection && matlab,
    };
    ZipMenu.render(element);
  }

  return {button, menu};
})();
