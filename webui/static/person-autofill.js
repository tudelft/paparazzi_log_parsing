// Keeps password managers out of the dialogs that edit other people. LastPass, 1Password, Bitwarden and Dashlane take a
// Username field for a sign-in form and fill in the administrator's own login.
//   PersonAutofill.off(root): marks the fields; .watch(root, isOpen): takes back what was filled in anyway.
window.PersonAutofill = (() => {
  const CHECK_MS = 200;
  const MARKERS = {'data-lpignore': 'true', 'data-1p-ignore': '', 'data-bwignore': '', 'data-form-type': 'other'};
  let timer = 0;

  // LastPass ignores its own data-lpignore marker, but skips search fields: text fields become type=search (same look)
  function off(root) {
    const fields = root.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden])');
    for (const input of fields) {
      if (input.type === 'text') input.type = 'search';
      input.autocomplete = 'off';
      for (const [marker, value] of Object.entries(MARKERS)) input.setAttribute(marker, value);
    }
  }

  // LastPass still fills in the administrator's own username (it goes by the label, whatever the markers and type).
  // What a person types or pastes is a trusted input event, a password manager's fill is not: a field nobody typed in
  // goes back to the value the dialog opened with (its value attribute), on screen and, with the function this gives,
  // before Save.
  function watch(root, isOpen) {
    const fields = [...root.querySelectorAll('input[type=search], input[type=email], input[type=text]')];
    for (const input of fields) {
      input.addEventListener('input', event => {
        if (event.isTrusted) input.dataset.typed = '1';
      });
    }
    function undo() {
      for (const input of fields) {
        if (!input.dataset.typed && input.value !== input.defaultValue) input.value = input.defaultValue;
      }
    }
    clearInterval(timer);
    timer = setInterval(() => {
      if (isOpen()) undo();
      else clearInterval(timer);
    }, CHECK_MS);
    return undo;
  }

  return {off, watch};
})();
