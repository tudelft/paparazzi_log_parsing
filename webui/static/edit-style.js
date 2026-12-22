// The style of the Edit <item> dialogs (edit-*.js) and of the Edit button of a list row.
document.head.insertAdjacentHTML('beforeend', `<style>
  .row-edit { text-align:right; white-space:nowrap; }
  .row-edit button { font-size:12px; padding:1px 8px; }
  .row-edit [data-row-more] { padding:1px 6px; }
  #edDialog [hidden] { display:none !important; }
  #edDialog { width:min(640px, calc(100% - 32px)); }
  #edDialog .dialog-header .menu-wrap { margin-left:auto; position:relative; }
  #edDialog .dialog-header .menu-wrap + button { margin-left:6px; }
  #edDialog .dialog-header .menu-pop { right:0; left:auto; }
  #edDialog .edit-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:10px; }
  #edDialog .edit-grid.two { grid-template-columns:repeat(auto-fit, minmax(min(100%,240px), 1fr)); }
  #edDialog .edit-grid .wide { grid-column:1 / -1; }
  #edDialog div.field { display:flex; flex-direction:column; gap:4px; font-size:12px; color:var(--mute); }
  #edDialog label.field textarea { font-size:14px; color:var(--txt); }
  #edDialog textarea { font:inherit; padding:6px 8px; border:1px solid var(--line); border-radius:6px;
    resize:vertical; color:var(--txt); background:var(--field, var(--card)); }
  #edDialog h4 { margin:12px 0 4px; }
  #edDialog .field-error, #edAct .dialog-error { color:var(--err); font-size:12px; }
  #edDialog .field-error:empty, #edDialog .dialog-error:empty, #edAct .dialog-error:empty { display:none; }
  /* location: boundary and 3D model */
  #edDialog .boundary-row { display:flex; align-items:center; gap:8px; font-size:14px; color:var(--txt); }
  #edDialog .boundary-row button { margin-left:auto; }
  #edDialog .boundary-row button + button { margin-left:0; }
  #edDialog .boundary-row .model-name { min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  /* aircraft: project history and 3D model */
  #edDialog .periods { display:flex; flex-direction:column; gap:4px; min-width:280px; }
  #edDialog .period { display:flex; gap:4px; align-items:center; flex-wrap:wrap; }
  #edDialog .period input[type=date] { width:132px; }
  #edDialog .period select { max-width:140px; }
  #edDialog .model-row { display:flex; gap:6px; align-items:center; flex-wrap:wrap; color:var(--txt); font-size:14px; }
  #edDialog .model-row > select { min-width:0; max-width:220px; }
  /* project: members */
  #edDialog .member-rows { max-height:280px; overflow:auto; border:1px solid var(--line); border-radius:6px; }
  #edDialog .member-row { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,220px) 30px; gap:8px;
    align-items:center; padding:4px 8px; border-top:1px solid var(--line); }
  #edDialog .member-row:first-child { border-top:0; }
  #edDialog .member-row.removed > span { text-decoration:line-through; color:var(--mute); }
  #edDialog .member-row button { padding:0 8px; }
  #edDialog .member-add { display:flex; gap:8px; align-items:center; margin-top:8px; }
  #edDialog .member-add input { flex:1; }
  #edDialog .member-matches { margin-top:4px; display:flex; flex-wrap:wrap; gap:4px; }
  #edDialog .member-matches button { font-size:12px; padding:2px 8px; }
</style>`);
