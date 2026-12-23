// What the Edit <item> dialogs (edit-*.js) ask of the server: the state, changes, and scripts loaded when first needed.
window.EditServer = (() => {
  async function read(url) {
    const response = await fetch(url);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Could not load (${response.status}).`);
    return data;
  }

  // The error text of a failed answer
  const errorText = async (response, fallback) => (await response.json().catch(() => ({}))).error || fallback;

  // A change through the API: true when it worked; otherwise the error is shown in errorElement (may be null).
  function send(method, url, body, errorElement) {
    const headers = {'Content-Type': 'application/json'};
    return request(url, {method, headers, body: JSON.stringify(body || {})}, errorElement);
  }

  // The same with files: form is a FormData
  const sendForm = (method, url, form, errorElement) => request(url, {method, body: form}, errorElement);

  async function request(url, options, errorElement) {
    try {
      const response = await fetch(url, options);
      if (!response.ok) throw new Error(await errorText(response, `Request failed (${response.status}).`));
      if (errorElement) errorElement.textContent = '';
      return true;
    } catch (error) {
      if (errorElement) errorElement.textContent = error.message;
      return false;
    }
  }

  // The signed-in user, asked once per page; again after a failure
  let userRequest = null;
  async function user() {
    userRequest ||= read('/api/me').then(data => data.user || {});
    try {
      return await userRequest;
    } catch (error) {
      userRequest = null;
      throw error;
    }
  }

  const loadScript = src => new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = false;  // several at once run in order
    script.onload = resolve;
    script.onerror = () => reject(new Error('Could not load ' + src));
    document.head.append(script);
  });

  function loadStyle(href) {
    if (document.querySelector(`link[href="${href}"]`)) return;
    document.head.insertAdjacentHTML('beforeend', `<link rel="stylesheet" href="${href}">`);
  }

  return {errorText, loadScript, loadStyle, read, send, sendForm, user};
})();
