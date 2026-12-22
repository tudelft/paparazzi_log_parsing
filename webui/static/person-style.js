// The style of the Edit person dialog (person-*.js), also of its tabs in a card of the person page (.pd-embedded).
document.head.insertAdjacentHTML('beforeend', `<style>
  #setupBox { border-color:var(--acc); margin:0 0 10px; }
  #setupUrl { width:100%; margin-top:8px; }
  label.field { display:flex; flex-direction:column; gap:2px; font-size:12px; color:var(--mute); }
  label.field input { font-size:14px; color:var(--txt); }
  .alias-chips { display:flex; flex-wrap:wrap; gap:6px; margin:4px 0 10px; }
  .alias-chip { display:inline-flex; align-items:center; gap:4px; }
  .alias-chip button { border:0; background:none; padding:0 2px; color:var(--mute); cursor:pointer; font-size:11px; }
  .alias-chip button:hover { color:var(--err); }
  .alias-add { display:flex; gap:6px; } .alias-add input { flex:1; }
  #personDialog { width:min(760px, calc(100% - 32px)); }
  .panel-actions { display:flex; gap:6px; align-items:center; }
  .pilot-link { font-size:13px; font-weight:400; margin-left:8px; }
  .tab-head { display:flex; align-items:center; gap:10px; margin:0 0 8px; }
  .tab-head h3 { margin:0; font-size:14px; }
  .tab-head details { margin-left:auto; }
  /* account and profile labels line up */
  #personContent .kv { margin-bottom:10px; grid-template-columns:minmax(0,11em) minmax(0,1fr); }
  .edit-val, .edit-key { cursor:pointer; border-radius:4px; }
  .edit-val:hover, .edit-key:hover { background:var(--hover); box-shadow:0 0 0 3px var(--hover); }
  .edit-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:10px; }
  .edit-grid .wide, .edit-grid div.field { grid-column:1 / -1; }
  .edit-grid div.field { display:flex; flex-direction:column; gap:4px; font-size:12px; color:var(--mute); }
  .edit-grid div.field label { font-size:14px; color:var(--txt); }
  #pdEditDialog { width:min(640px, calc(100% - 32px)); }
  #pdEditDialog textarea, #profileForm textarea { font:inherit; padding:6px 8px; border:1px solid var(--line);
    border-radius:6px; resize:vertical; }
  .field-error { color:var(--err); font-size:12px; }
  .field-error:empty, .dialog-error:empty { display:none; }
  .person-header { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; }
  #personHeading { font-size:20px; margin:0; }
  #personIdentity { color:var(--mute); margin:4px 0 12px; }
  .account-help { margin:10px 0; }
  /* from TU Delft */
  .edit-grid input[readonly] { background:transparent; border-style:dashed; color:var(--mute); cursor:default; }
  /* text fields made search fields (PersonAutofill.off) */
  dialog input[type=search] { -webkit-appearance:none; appearance:none; }
  dialog input[type=search]::-webkit-search-cancel-button { display:none; }
  .sso-kv { grid-template-columns:minmax(0,14em) minmax(0,1fr); font-size:13px; }
  .sso-kv > span { overflow-wrap:anywhere; }
  .sso-kv > span.mute { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  table.merge-plan { width:100%; border-collapse:collapse; font-size:13px; }
  table.merge-plan td { padding:3px 4px; border-bottom:1px solid var(--line); }
  table.merge-plan td:last-child { text-align:right; }
  #personContent { padding-top:16px; }
  .panel-row { display:flex; gap:8px; flex-wrap:wrap; align-items:end; margin:12px 0; }
  #personDialog button.sec { background:var(--sec); color:var(--txt); }
  #personDialog .menu-wrap, #pdMoreWrap { position:relative; }
  .pd-embedded .kv { grid-template-columns:minmax(0,11em) minmax(0,1fr); }
  .pd-embedded .tab-head h2 { margin:0; }
  .pd-embedded .tab-head h2 + button { margin-left:auto; }
  /* as on People */
  .pd-embedded [data-review="approve"], .pd-embedded [data-open-upload] { background:var(--btn); color:#fff; }
</style>`);
window.PersonStyle = true;  // for EditDialogs, which loads the person-*.js files that are missing
