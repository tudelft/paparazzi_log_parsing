function renderUnlinked() {
  const uq = ($('unlinkedQ').value || '').trim().toLowerCase();
  const shown = data.unlinked.filter(e => !uq || [e.name, ...(e.names || []), ...(e.board_ids || [])].join(' ').toLowerCase().includes(uq));
  for (const key of [...ticks.unlinked]) if (!data.unlinked[+key]) ticks.unlinked.delete(key);
  $('unlinkedCount').textContent = String(data.unlinked.length);
  $('unlinkedHead').innerHTML = '<tr><th class="chk"></th><th>Name in log</th><th>Board id</th><th>Seen</th><th>Upload folder</th><th>Folder hint</th></tr>';
  const index = new Map(data.unlinked.map((e, i) => [e, i]));
  $('unlinked').innerHTML = shown.map(e => {
    const idx = index.get(e);
    const boards = (e.board_ids || []).join(', ');
    const folders = (e.folders || []).join(', ');
    const extra = (e.names || []).filter(n => n !== e.name);
    const cand = e.candidates || [];
    return `<tr>${tickBox('unlinked', String(idx), e.name)}<td>${esc(e.name)}${extra.length ? `<div class="mute">also ${extra.map(esc).join(', ')}</div>` : ''}</td>
      <td class="mono">${esc(boards)}</td><td>${e.count}×</td><td><span class="folder-list" title="${esc(folders)}">${esc(folders)}</span></td>
      <td class="mute">${cand.length ? esc(cand.map(c => c.name).join(', ')) + (cand.length > 1 ? ' — pick one' : '') : ''}</td></tr>`;
  }).join('') || '<tr><td colspan="6" class="mute">Nothing matches the filter.</td></tr>';
  paintBars();
}
