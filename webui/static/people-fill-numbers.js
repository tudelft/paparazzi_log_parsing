function openFillNumbers() {
  $('fillNumbersError').hidden = true;
  $('fillNumbersStatus').textContent = '';
  $('fillNumbersResult').innerHTML = '';
  $('fillNumbersRun').disabled = false;
  $('fillNumbersDialog').showModal();
}
async function fillNumbers() {
  const run = $('fillNumbersRun');
  run.disabled = true;
  $('fillNumbersError').hidden = true;
  $('fillNumbersResult').innerHTML = '';
  $('fillNumbersStatus').textContent = 'Reading the PDFs… this can take a minute.';
  try {
    const d = await adminApi('/api/admin/qualifications/fill-numbers', {method:'POST'});
    const row = r => `<tr><td>${esc(r.person)}</td><td>${esc(r.category)}</td><td class="mono">${esc(r.number || '')}</td>
      <td><button type="button" class="sec" onclick="$('fillNumbersDialog').close();selectPerson(${r.user_id},'qualifications')">Open</button></td></tr>`;
    $('fillNumbersStatus').textContent = d.filled.length || d.unread.length || d.later.length
      ? `Filled ${d.filled.length}; ${d.unread.length} could not be read.` + (d.later.length ? ` ${d.later.length} not read yet: press Read PDFs again.` : '')
      : 'Nothing to fill: every approved certificate that needs a number has one.';
    $('fillNumbersResult').innerHTML = (d.filled.length ? `<h3>Filled</h3><table><tbody>${d.filled.map(row).join('')}</tbody></table>` : '')
      + (d.unread.length ? `<h3>Could not be read</h3><p class="mute">No PDF, or no number found in it${d.ocr ? ' (also not with OCR)' : ' (scans need OCR, which is not installed on the server)'}.
        Add these with Edit on the person's Qualifications tab.</p>
        <table><tbody>${d.unread.map(row).join('')}</tbody></table>` : '');
  } catch (error) {
    $('fillNumbersStatus').textContent = '';
    $('fillNumbersError').textContent = error.message;
    $('fillNumbersError').hidden = false;
  } finally { run.disabled = false; }
}
