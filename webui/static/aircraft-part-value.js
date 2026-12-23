// What is fitted on an aircraft, with its amount and arrangement: as text and as fields. For the aircraft and the
// flight page. From theme.js: esc().
window.PartValue = (() => {
  // "4× 6S 11000mAh (12S2P)"; the amount only when there is more than one, the arrangement when it has one
  function text({value, amount, arrangement}) {
    if (!value) return value;
    const counted = amount > 1 ? `${amount}× ${value}` : value;
    return arrangement ? `${counted} (${arrangement})` : counted;
  }

  // attributes: its name or data attribute, and more. As the server takes it: 1 to 999, empty: 1
  const amountInputHtml = (attributes, amount) =>
    `<input type="number" min="1" max="999" step="1" ${attributes} value="${amount}">`;

  const readAmount = input => input.value ? Number(input.value) : null;

  const arrangementInputHtml = (attributes, arrangement = '') =>
    `<input ${attributes} maxlength="60" autocomplete="off" value="${esc(arrangement)}" placeholder="12S2P"
      title="How they are connected or placed, such as 12S2P or 2 front, 2 rear (optional)">`;

  // The class of an element with these fields: one of something has no arrangement to ask for, unless it was entered
  const arrangementClass = ({amount, arrangement}) => amount > 1 || arrangement ? 'has-arrangement' : '';

  function showArrangement(element, line) {
    element.classList.toggle('has-arrangement', Boolean(arrangementClass(line)));
  }

  return {amountInputHtml, arrangementClass, arrangementInputHtml, readAmount, showArrangement, text};
})();
