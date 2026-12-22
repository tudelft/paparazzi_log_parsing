// The people in the Edit aircraft dialog: the names offered for Manager and Current user, and the account of a typed
// name.
window.EditAircraftPeople = (() => {
  const $ = id => document.getElementById(id);
  let people = [];

  const isSame = (text, typed) => text.toLowerCase() === typed;

  function fillLists() {
    const staff = people.filter(person => !person.is_external);
    const isShared = name => staff.filter(person => isSame(person.display_name, name.toLowerCase())).length > 1;
    const managerOption = ({display_name: name, username}) =>
      isShared(name) ? datalistOption(username, name) : datalistOption(name, username);  // shared: picked by username
    $('edPeopleNames').innerHTML = people.map(person => datalistOption(person.display_name, person.username)).join('');
    $('edManagerNames').innerHTML = staff.map(managerOption).join('');
  }

  // Once per page. Without the names everything else in the dialog still works.
  async function load() {
    if (people.length) return;
    try {
      const response = await fetch('/api/people');
      people = response.ok ? await response.json() : [];
      fillLists();
    } catch { /* no names offered */ }
  }

  // Typed a username or another spelling of a registered name: write it as that person's display name.
  function writeDisplayName(input) {
    const typed = input.value.trim().toLowerCase();
    const staff = people.filter(person => !person.is_external);
    const match = typed && (staff.find(person => isSame(person.username, typed))
      || staff.find(person => isSame(person.display_name, typed))
      || people.find(person => isSame(person.display_name, typed)));
    input.value = match ? match.display_name : input.value.trim();
  }

  // The Manager field links the account whose display name or username was typed or picked; other text is refused.
  function linkManager(input) {
    const typed = input.value.trim().toLowerCase();
    const matches = people.filter(person => typed && !person.is_external
      && (isSame(person.display_name, typed) || isSame(person.username, typed)));
    const isLinked = matches.length === 1;
    input.dataset.pid = isLinked ? matches[0].id : '';
    input.setCustomValidity(typed && !isLinked ? 'Pick a registered person from the list.' : '');
  }

  function attach() {
    EditFrame.control('manager')?.addEventListener('input', event => linkManager(event.target));
    EditFrame.control('current_user')?.addEventListener('change', event => writeDisplayName(event.target));
  }

  return {attach, load};
})();
