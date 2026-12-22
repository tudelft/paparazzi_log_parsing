// The Fill numbers from PDFs dialog (administrators): the server reads the missing numbers from the certificates.
// From people-state.js: PeopleState, $. From people-dialog.js: PeopleDialog. From the theme: esc.
window.PeopleFillNumbers = (() => {
  function open() {
    $('fillNumbersError').hidden = true;
    $('fillNumbersStatus').textContent = '';
    $('fillNumbersResult').innerHTML = '';
    $('fillNumbersRun').disabled = false;
    $('fillNumbersDialog').showModal();
  }

  function openPerson(id) {
    $('fillNumbersDialog').close();
    PeopleDialog.select(id, 'qualifications');
  }

  // ---- The result: {filled, unread: qualifications, later: those not read yet, ocr: whether the server has OCR}

  function rowHtml(item) {
    const open = `PeopleFillNumbers.openPerson(${item.user_id})`;
    return `<tr>
      <td>${esc(item.person)}</td>
      <td>${esc(item.category)}</td>
      <td class="mono">${esc(item.number || '')}</td>
      <td><button type="button" class="sec" onclick="${open}">Open</button></td></tr>`;
  }

  const tableHtml = items => `<table><tbody>${items.map(rowHtml).join('')}</tbody></table>`;

  function unreadHtml(items, hasOcr) {
    const ocr = hasOcr ? ' (also not with OCR)' : ' (scans need OCR, which is not installed on the server)';
    return `<h3>Could not be read</h3><p class="mute">No PDF, or no number found in it${ocr}.
        Add these with Edit on the person's Qualifications tab.</p>
        ${tableHtml(items)}`;
  }

  function statusText({filled, unread, later}) {
    if (!filled.length && !unread.length && !later.length) {
      return 'Nothing to fill: every approved certificate that needs a number has one.';
    }
    const rest = later.length ? ` ${later.length} not read yet: press Read PDFs again.` : '';
    return `Filled ${filled.length}; ${unread.length} could not be read.${rest}`;
  }

  async function run() {
    $('fillNumbersRun').disabled = true;
    $('fillNumbersError').hidden = true;
    $('fillNumbersResult').innerHTML = '';
    $('fillNumbersStatus').textContent = 'Reading the PDFs… this can take a minute.';
    try {
      const result = await PeopleState.request('/api/admin/qualifications/fill-numbers', {method: 'POST'});
      $('fillNumbersStatus').textContent = statusText(result);
      $('fillNumbersResult').innerHTML = (result.filled.length ? `<h3>Filled</h3>${tableHtml(result.filled)}` : '')
        + (result.unread.length ? unreadHtml(result.unread, result.ocr) : '');
    } catch (error) {
      $('fillNumbersStatus').textContent = '';
      $('fillNumbersError').textContent = error.message;
      $('fillNumbersError').hidden = false;
    } finally {
      $('fillNumbersRun').disabled = false;
    }
  }

  return {open, openPerson, run};
})();
