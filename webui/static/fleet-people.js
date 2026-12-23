// Registered users for the Manager / Current user boxes. Current user may be free text; the manager is always an
// account (not external), picked from its own list.
let people = [];
function loadPeople() {
  return fetch('/api/people').then(r => r.ok ? r.json() : []).then(list => {
    people = list;
    $('peopleNames').innerHTML = people.map(p => datalistOption(p.display_name, p.username)).join('');
    const staff = people.filter(p => !p.is_external);
    const shared = n => staff.filter(p => p.display_name.toLowerCase() === n.toLowerCase()).length > 1;
    $('managerNames').innerHTML = staff.map(p => shared(p.display_name)  // a shared name is picked by username
      ? datalistOption(p.username, p.display_name)
      : datalistOption(p.display_name, p.username)).join('');
  }).catch(() => {});
}
// Typed a username or another spelling of a registered name: write it as that user's display name.
function matchPerson(input) {
  const v = input.value.trim().toLowerCase();
  const hit = v && (people.find(p => !p.is_external && p.username.toLowerCase() === v)
    || people.find(p => !p.is_external && p.display_name.toLowerCase() === v) || people.find(p => p.display_name.toLowerCase() === v));
  input.value = hit ? hit.display_name : input.value.trim();
}
// The manager box links the account whose display name or username was typed or picked; other text is refused.
function matchManager(input) {
  const v = input.value.trim().toLowerCase();
  const hits = v ? people.filter(p => !p.is_external && (p.display_name.toLowerCase() === v || p.username.toLowerCase() === v)) : [];
  input.dataset.pid = hits.length === 1 ? hits[0].id : '';
  input.setCustomValidity(v && hits.length !== 1 ? 'Pick a registered person from the list.' : '');
}
