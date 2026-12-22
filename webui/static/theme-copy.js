// Copy to the clipboard: copyText(), and small copy buttons.
// From theme-base.js: esc().
(() => {
  const COPIED_MS = 1500;

  // Also without the clipboard API (plain http): selects the text in a temporary field. False when it failed.
  window.copyText = async function (text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      const field = document.createElement('textarea');
      field.value = text;
      document.body.append(field);
      field.select();
      const isCopied = document.execCommand('copy');
      field.remove();
      return isCopied;
    }
  };

  // For example copyButton('1234', 'flight number 1234')
  window.copyButton = (text, what) => {
    const label = `Copy ${esc(what || text)}`;
    return `<button type="button" class="copy-btn" data-copy="${esc(text)}" title="${label}"
      aria-label="${label}">⧉</button>`;
  };

  // ✓ for a moment (a button with a text, class copy-text: Copied)
  function showCopied(button) {
    const label = button.dataset.copyLabel || button.textContent;
    button.dataset.copyLabel = label;
    button.classList.add('copied');
    button.textContent = button.classList.contains('copy-text') ? 'Copied' : '✓';
    clearTimeout(button.copyTimer);
    button.copyTimer = setTimeout(() => {
      button.textContent = label;
      button.classList.remove('copied');
      delete button.dataset.copyLabel;
    }, COPIED_MS);
  }

  // Every element with data-copy. Before the handlers of the page (capture): a click on it does not expand a row or
  // follow a link.
  document.addEventListener('click', async event => {
    const button = event.target.closest?.('[data-copy]');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    const text = button.dataset.copy;
    if (await window.copyText(text)) showCopied(button);
    else prompt('Copy:', text);
  }, true);
})();
