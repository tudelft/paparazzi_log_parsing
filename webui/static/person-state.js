(function () {
  const $ = id => document.getElementById(id);
  window.PD = {ctx: {}, people: {users: []}, me: null, profileOn: false, mailOn: false,
    selectedPerson: null, selectedTab: 'details', panelGeneration: 0, personProfile: null, profileEdit: null, keyTicks: new Set()};
  const personTabs = user => ['details', ...(PD.profileOn && !user?.is_external ? ['profile'] : []), 'qualifications', 'api', 'aliases'];

  const today = () => Times.today();
  // After a change: the page reads its data again, then the open person is shown with it.
  async function load() {
    await PD.ctx.reload?.();
    PD.people = PD.ctx.people?.() || PD.people;
    PD.me = PD.ctx.me?.() || PD.me;
    if ($('personDialog').open || PD.ctx.target) PD.renderPersonPanel();
    await PD.ctx.changed?.();  // the person page: its header and tab labels follow
  }
  function goTo(id) { PD.selectedPerson = id; PD.selectedTab = 'details'; PD.ctx.select?.(id); }
  async function adminApi(url, options) {
    const r = await fetch(url, options);
    if (r.status === 401) { location.href = '/login'; throw new Error('Please sign in again.'); }
    const data = await r.json().catch(() => { throw new Error(`Invalid server response (${r.status}). Reload before retrying.`); });
    if (!r.ok) throw new Error(data.error || 'Request failed');
    return data;
  }
  // A change through the API: the error goes to out; true when it worked (the caller reloads).
  async function call(method, url, body, out) {
    try {
      await adminApi(url, {method, headers: {'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
      out.textContent = '';
      return true;
    } catch (error) { out.textContent = error.message; return false; }
  }
  Object.assign(PD, {adminApi, call, goTo, load, personTabs, today});
})();
