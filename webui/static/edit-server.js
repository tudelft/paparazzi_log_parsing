// What the Edit <item> dialogs (edit-*.js) ask of the server: reading, changes, the user, scripts loaded later.
window.EditServer = (() => {
  async function read(url) {
    const r = await fetch(url);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Could not load (${r.status}).`);
    return data;
  }
  // A change through the API: the error goes to out; true when it worked.
  async function call(method, url, body, out) {
    try {
      const r = await fetch(url, {method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body || {})});
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Request failed (${r.status}).`);
      if (out) out.textContent = '';
      return true;
    } catch (error) { if (out) out.textContent = error.message; return false; }
  }
  let mePromise = null;
  const me = () => (mePromise = mePromise || read('/api/me').then(d => d.user || {}));
  const script = src => new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = src; s.async = false; s.onload = ok; s.onerror = () => fail(new Error('Could not load ' + src));
    document.head.append(s);
  });
  const style = href => { if (!document.querySelector(`link[href="${href}"]`)) document.head.insertAdjacentHTML('beforeend', `<link rel="stylesheet" href="${href}">`); };
  return {read, call, me, script, style};
})();
