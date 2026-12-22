(function () {
  const $ = id => document.getElementById(id);
  const style = document.createElement('style');
  style.textContent = `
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
    #personContent .kv { margin-bottom:10px; grid-template-columns:minmax(0,11em) minmax(0,1fr); }  /* account and profile labels line up */
    .edit-val, .edit-key { cursor:pointer; border-radius:4px; }
    .edit-val:hover, .edit-key:hover { background:var(--hover); box-shadow:0 0 0 3px var(--hover); }
    .edit-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:10px; }
    .edit-grid .wide, .edit-grid div.field { grid-column:1 / -1; }
    .edit-grid div.field { display:flex; flex-direction:column; gap:4px; font-size:12px; color:var(--mute); }
    .edit-grid div.field label { font-size:14px; color:var(--txt); }
    #pdEditDialog { width:min(640px, calc(100% - 32px)); }
    #pdEditDialog textarea, #profileForm textarea { font:inherit; padding:6px 8px; border:1px solid var(--line); border-radius:6px; resize:vertical; }
    .field-error { color:var(--err); font-size:12px; }
    .field-error:empty, .dialog-error:empty { display:none; }
    .person-header { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; }
    #personHeading { font-size:20px; margin:0; }
    #personIdentity { color:var(--mute); margin:4px 0 12px; }
    .account-help { margin:10px 0; }
    .edit-grid input[readonly] { background:transparent; border-style:dashed; color:var(--mute); cursor:default; }  /* from TU Delft */
    dialog input[type=search] { -webkit-appearance:none; appearance:none; }  /* text fields made search fields (noAutofill) */
    dialog input[type=search]::-webkit-search-cancel-button { display:none; }
    .sso-kv { grid-template-columns:minmax(0,14em) minmax(0,1fr); font-size:13px; }
    .sso-kv > span { overflow-wrap:anywhere; } .sso-kv > span.mute { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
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
    .pd-embedded [data-review="approve"], .pd-embedded [data-open-upload] { background:var(--btn); color:#fff; }  /* as on People */`;
  document.head.append(style);
  const holder = document.createElement('div');
  holder.innerHTML = `
  <dialog id="personDialog" class="entry-dialog" aria-labelledby="personHeading">
    <div id="personPanel">
      <div class="person-header">
        <h2 id="personHeading"></h2>
        <span class="panel-actions">
          <button type="button" class="sec" id="editPerson" onclick="PD.openEditPerson()">Edit account</button>
          <span class="menu-wrap" id="pdMoreWrap" hidden><button type="button" class="sec" id="pdMoreBtn" aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="Rare actions">⋯</button>
            <div class="menu-pop" id="pdMoreMenu" role="menu" hidden></div></span>
          <button type="button" class="sec" id="closePerson" aria-label="Close" title="Close" onclick="this.closest('dialog').close()">Close</button></span>
      </div>
      <p id="personIdentity"></p>
      <p id="pdErr" class="dialog-error" role="alert"></p>
      <div id="setupBox" hidden>
        <strong id="setupHint"></strong>
        <input id="setupUrl" readonly>
        <div style="margin-top:8px"><button type="button" class="sec" onclick="PD.copySetup()">Copy link</button> <span id="copied" class="mute"></span></div>
      </div>
      <div class="seg-tabs" role="tablist" aria-label="Person" id="personTabs" hidden>
        <button type="button" role="tab" id="tab-details" aria-controls="personContent" onclick="PD.selectPersonTab('details')">Details</button>
        <button type="button" role="tab" id="tab-profile" aria-controls="personContent" onclick="PD.selectPersonTab('profile')" hidden>Profile</button>
        <button type="button" role="tab" id="tab-qualifications" aria-controls="personContent" onclick="PD.selectPersonTab('qualifications')">Qualifications</button>
        <button type="button" role="tab" id="tab-api" aria-controls="personContent" onclick="PD.selectPersonTab('api')">API keys</button>
        <button type="button" role="tab" id="tab-aliases" aria-controls="personContent" onclick="PD.selectPersonTab('aliases')">Aliases</button>
      </div>
      <div id="personContent" role="tabpanel"></div>
    </div>
  </dialog>
    <dialog class="entry-dialog" id="pdEditDialog" aria-labelledby="pdEditTitle" onkeydown="if(event.key==='Escape'){event.preventDefault();this.close();}">
    <div class="dialog-header"><h2 id="pdEditTitle"></h2><button type="button" onclick="this.closest('dialog').close()">Close</button></div>
    <form id="pdEditForm" class="dialog-fields">
      <p class="mute" id="pdEditWhat" style="margin:0"></p>
      <div id="pdEditFields"></div>
      <p class="dialog-error" id="pdEditError" role="alert"></p>
      <div class="row"><button type="submit" class="primary" id="pdEditSave">Save</button> <button type="button" class="sec" onclick="this.closest('dialog').close()">Cancel</button></div>
    </form>
    </dialog>
    <dialog class="entry-dialog" id="mergeDialog" aria-labelledby="mergeTitle" onkeydown="if(event.key==='Escape'){event.preventDefault();this.close();}">
    <div class="dialog-header"><h2 id="mergeTitle">Merge into…</h2><button type="button" onclick="this.closest('dialog').close()" aria-label="Close Merge">Close</button></div>
    <p class="mute" id="mergeIntro"></p>
    <p id="mergeError" class="dialog-error" role="alert"></p>
    <form class="dialog-fields" onsubmit="event.preventDefault();PD.mergeUser()">
      <label class="field">Keep account<select id="mergeInto" required onchange="PD.mergePreview()"></select></label>
      <table class="merge-plan" id="mergePlan" hidden></table>
      <div class="row"><button type="submit" class="primary" id="mergeButton" disabled>Merge</button> <button type="button" class="sec" onclick="this.closest('dialog').close()">Cancel</button></div>
    </form>
    </dialog>
    <dialog class="entry-dialog" id="ssoDialog" aria-labelledby="ssoTitle" onkeydown="if(event.key==='Escape'){event.preventDefault();this.close();}">
    <div class="dialog-header"><h2 id="ssoTitle">Move TU Delft sign-in</h2><button type="button" onclick="this.closest('dialog').close()" aria-label="Close Move TU Delft sign-in">Close</button></div>
    <p class="mute" id="ssoIntro"></p>
    <p id="ssoError" class="dialog-error" role="alert"></p>
    <form class="dialog-fields" onsubmit="event.preventDefault();PD.moveSso()">
      <label class="field">Move to<select id="ssoTo" onchange="document.getElementById('ssoNew').hidden = this.value !== 'new'"></select></label>
      <div class="dialog-fields" id="ssoNew" hidden>
        <label class="field">Username of the new account<input id="ssoHandle" maxlength="40" autocomplete="off"></label>
        <label class="field">Display name<input id="ssoDisplayName" maxlength="80" autocomplete="off"></label>
      </div>
      <label id="ssoEmailRow"><input type="checkbox" id="ssoEmail"> <span id="ssoEmailText"></span></label>
      <label id="ssoNameRow"><input type="checkbox" id="ssoName"> <span id="ssoNameText"></span></label>
      <div class="row"><button type="submit" class="primary">Move sign-in</button> <button type="button" class="sec" onclick="this.closest('dialog').close()">Cancel</button></div>
    </form>
    </dialog>
  <dialog class="entry-dialog" id="pdActDialog" aria-labelledby="pdActTitle" style="width:min(460px,calc(100% - 32px))" onkeydown="if(event.key==='Escape'){event.preventDefault();this.close();}">
    <div class="dialog-header"><h2 id="pdActTitle"></h2><button type="button" onclick="this.closest('dialog').close()">Close</button></div>
    <form id="pdActForm" class="dialog-fields">
      <div id="pdActBody"></div>
      <p class="dialog-error" id="pdActError" role="alert"></p>
      <div class="row"><button type="submit" class="primary" id="pdActOk">OK</button> <button type="button" class="sec" onclick="this.closest('dialog').close()">Cancel</button></div>
    </form>
  </dialog>`;
  document.body.append(...holder.children);
})();
