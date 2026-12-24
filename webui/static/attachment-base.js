// Small helpers of the additional files (attachment-*.js, attachments.js). First of these files.
window.AttachmentBase = (() => {
  const byId = id => document.getElementById(id);
  const option = (value, text) => Object.assign(document.createElement('option'), {value, textContent: text});

  function sizeText(bytes) {
    if (bytes >= 2 ** 30) return `${(bytes / 2 ** 30).toFixed(2)} GiB`;
    if (bytes >= 2 ** 20) return `${(bytes / 2 ** 20).toFixed(1)} MiB`;
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }

  // The JSON answer of a request; unlike the theme's api() it also refuses an answer that is not JSON (a proxy's page)
  async function api(url, options) {
    const response = await fetch(url, options);
    const isJson = (response.headers.get('Content-Type') || '').includes('application/json');
    if (!isJson) throw Error(`Server returned HTTP ${response.status}.`);
    const data = await response.json();
    if (!response.ok) throw Error(data.error || `HTTP ${response.status}`);
    return data;
  }
  const sendJson = (method, url, body) =>
    api(url, {method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});

  // Files dragged onto `element` (highlighting `mark` while over it) are passed to onFiles
  function onDrop(element, onFiles, mark = element) {
    let depth = 0;  // dragenter and dragleave also come from the elements inside
    const hasFiles = event => [...(event.dataTransfer?.types || [])].includes('Files');
    const leave = () => {
      depth = 0;
      mark.classList.remove('af-over');
    };
    element.addEventListener('dragenter', event => {
      if (!hasFiles(event)) return;
      depth++;
      mark.classList.add('af-over');
    });
    element.addEventListener('dragleave', () => {
      depth--;
      if (depth <= 0) leave();
    });
    element.addEventListener('dragover', event => {
      if (hasFiles(event)) event.preventDefault();
    });
    element.addEventListener('drop', event => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      leave();
      if (event.dataTransfer.files.length) onFiles([...event.dataTransfer.files]);
    });
  }

  return {api, byId, onDrop, option, sendJson, sizeText};
})();
