// Reads the evidence chosen in the Add qualification dialog (qualification-upload.js; PDF text, QR code, OCR on the
// server) and fills the fields: empty ones, and ones filled from an earlier file and not changed since. Typed values
// stay. An upload is {form, covers, filled}: filled holds {field: {value, source}} of what was filled here.
// From the theme: esc.
window.QualificationEvidence = (() => {
  const FIELD_LABELS = {number: 'Number', valid_from: 'Valid from', valid_until: 'Valid until'};
  const SOURCE_LABELS = {qr: 'QR code', text: 'PDF text', ocr: 'OCR'};
  const RETRY_MS = 3000;
  const MAX_RETRIES = 10;

  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const muted = text => `<span class="mute">${text}</span>`;

  // {field: source} of the values filled from the evidence that the person has not changed since
  function claims({form, filled}) {
    const unchanged = Object.entries(filled)
      .filter(([name, hit]) => form.elements[name].value && form.elements[name].value === hit.value);
    return Object.fromEntries(unchanged.map(([name, hit]) => [name, hit.source]));
  }

  // Clear the values filled from an earlier file, unless the person changed them since
  function clearFilled(upload) {
    for (const [name, hit] of Object.entries(upload.filled)) {
      const input = upload.form.elements[name];
      if (input.value === hit.value) input.value = '';
    }
    upload.filled = {};
  }

  function requestBody(upload, file) {
    const {form} = upload;
    const body = new FormData();
    const fromEarlierFile = claims(upload);  // not compared with this file
    for (const name of ['valid_from', 'valid_until', 'number']) {
      const value = form.elements[name].value;
      if (value && !fromEarlierFile[name]) body.append(name, value);
    }
    if (form.elements.type_id.value) body.append('type_id', form.elements.type_id.value);
    body.append('evidence', file);
    return body;
  }

  // ---- The result: the fields, and what was read below them

  // Gives a text per value read that the chosen type asks for
  function fillFields(upload, found) {
    const texts = [];
    for (const [name, label] of Object.entries(FIELD_LABELS)) {
      const hit = found[name];
      const input = upload.form.elements[name];
      if (!hit || input.closest('[data-field]').hidden) continue;
      if (!input.value) {
        input.value = hit.value;
        upload.filled[name] = {value: hit.value, source: hit.source};
      }
      texts.push(`${label} ${esc(hit.value)} ${muted(`(${SOURCE_LABELS[hit.source] || esc(hit.source)})`)}`);
    }
    // keep the date pickers' min/max in step with the values
    upload.form.elements.valid_from.onchange();
    upload.form.elements.valid_until.onchange();
    return texts;
  }

  function qrText(qr) {
    if (qr?.authority) return ` · QR code of ${esc(qr.authority.name)}`;
    return qr?.status === 'none' ? ' · no QR code found' : '';
  }

  function resultHtml(result, texts) {
    const read = texts.length ? `Read: ${texts.join(' · ')}`
      : muted('Nothing recognised in the evidence; fill in the fields.');
    const notes = (result.notes || []).map(note => `<div class="mute">${esc(note)}</div>`);
    const issues = (result.issues || []).map(issue => `<div style="color:var(--err)">${esc(issue)}</div>`);
    return read + qrText(result.qr) + notes.join('') + issues.join('')
      + '<div class="mute">Check the values: an admin confirms them on approval.</div>';
  }

  // One per panel: the server reads one file per person at a time, so a file chosen meanwhile is read when the
  // running read is done. manager is the QualificationManager. Gives read(upload).
  function readerFor(manager) {
    let latest = 0;  // number of the newest file chosen
    let isBusy = false;
    let waiting = null;  // the upload whose file was chosen while another one was read

    // 429: a read of this person is still running (e.g. in another tab); wait and try again
    async function request(body, number) {
      for (let retries = 0; ; retries++) {
        try {
          return await manager.request(`/api/users/${manager.userId}/qualifications/read`, {method: 'POST', body});
        } catch (error) {
          if (error.status !== 429 || retries >= MAX_RETRIES || number !== latest) throw error;
          await pause(RETRY_MS);
        }
      }
    }

    // Not always in the form of the read that ended: the panel may have been drawn again in the meantime
    function readWaiting() {
      if (!waiting) return;
      const upload = waiting;
      waiting = null;
      read(upload);
    }

    async function read(upload) {
      const {form} = upload;
      const box = form.querySelector('[data-read-result]');
      const file = form.elements.evidence.files[0];
      const number = ++latest;
      box.hidden = !file;
      if (!file) {
        clearFilled(upload);
        return;
      }
      box.innerHTML = muted('Reading the evidence…');
      if (isBusy) {
        waiting = upload;
        return;
      }
      isBusy = true;
      let result;
      try {
        result = await request(requestBody(upload, file), number);
      } catch (error) {
        if (number !== latest) return;
        clearFilled(upload);  // values read from the previous file do not belong to this one
        box.innerHTML = muted(`Could not read the evidence: ${esc(error.message)}`);
        return;
      } finally {
        isBusy = false;
        readWaiting();
      }
      if (number !== latest || form.elements.evidence.files[0] !== file) return;  // another file was chosen
      clearFilled(upload);  // values of the previous file go, unless the person changed them
      const texts = fillFields(upload, result.found);
      upload.covers.suggest(result.suggestions || []);
      box.innerHTML = resultHtml(result, texts);
    }

    return read;
  }

  return {claims, readerFor};
})();
