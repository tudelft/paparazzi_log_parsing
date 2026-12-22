// The band above the header while an administrator views the site as someone else (LOGDB_VIEW_AS).
window.ViewAsBar = (() => {
  // by: the administrator, user: the person viewed as (viewing_as_by and user of /api/me)
  function paint(by, user) {
    document.getElementById('viewAsBar')?.remove();
    if (!by || !user) return;
    const bar = document.createElement('div');
    bar.id = 'viewAsBar';
    bar.setAttribute('role', 'status');
    const text = document.createElement('span');
    text.innerHTML = 'Viewing as <b></b>: you see and change everything as this person.';
    text.querySelector('b').textContent = user.display_name;
    text.title = `Signed in as ${by.display_name}. Passwords, API keys and script sign-ins stay blocked.`;
    bar.append(text, stopButton(user));
    document.body.prepend(bar);
  }

  function stopButton(user) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Stop viewing as';
    button.onclick = async () => {
      button.disabled = true;
      await fetch('/api/view-as/stop', {method: 'POST'});
      location.href = `/people/${user.id}`;
    };
    return button;
  }

  return {paint};
})();
