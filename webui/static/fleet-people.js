// The registered people for the Manager and Current user boxes of Add aircraft. Current user may be free text; the
// manager is always an account (not external), picked from its own list. Edit aircraft has its own
// (edit-aircraft-people.js).
// From fleet-state.js: $. From the theme: datalistOption.
window.FleetPeople = (() => {
  let people = [];

  const isSame = (text, typed) => text.toLowerCase() === typed;
  const typedIn = input => input.value.trim().toLowerCase();
  const staff = () => people.filter(person => !person.is_external);

  function fillLists() {
    const names = staff().map(person => person.display_name.toLowerCase());
    const isShared = name => names.filter(other => other === name.toLowerCase()).length > 1;
    const managerOption = ({display_name: name, username}) =>
      isShared(name) ? datalistOption(username, name) : datalistOption(name, username);  // shared: picked by username
    $('peopleNames').innerHTML = people.map(person => datalistOption(person.display_name, person.username)).join('');
    $('managerNames').innerHTML = staff().map(managerOption).join('');
  }

  // Without the names the rest of the page still works
  async function load() {
    try {
      const response = await fetch('/api/people');
      people = response.ok ? await response.json() : [];
      fillLists();
    } catch { /* no names offered */ }
  }

  // Typed a username or another spelling of a registered name: write it as that person's display name
  function writeDisplayName(input) {
    const typed = typedIn(input);
    const match = typed && (staff().find(person => isSame(person.username, typed))
      || staff().find(person => isSame(person.display_name, typed))
      || people.find(person => isSame(person.display_name, typed)));
    input.value = match ? match.display_name : input.value.trim();
  }

  // The manager box links the account whose display name or username was typed or picked; other text is refused
  function linkManager(input) {
    const typed = typedIn(input);
    const matches = staff().filter(person =>
      typed && (isSame(person.display_name, typed) || isSame(person.username, typed)));
    const isLinked = matches.length === 1;
    input.dataset.pid = isLinked ? matches[0].id : '';
    input.setCustomValidity(typed && !isLinked ? 'Pick a registered person from the list.' : '');
  }

  return {linkManager, load, writeDisplayName};
})();
