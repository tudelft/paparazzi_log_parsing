// What is fitted on an aircraft, with its amount: as text and as a field. For the aircraft and the flight page.
window.PartValue = (() => {
  // "8× Hitech servo"; the amount only when there is more than one
  const text = ({value, amount}) => value && amount > 1 ? `${amount}× ${value}` : value;

  // attributes: its name or data attribute, and more. As the server takes it: 1 to 999, empty: 1
  const amountInputHtml = (attributes, amount) =>
    `<input type="number" min="1" max="999" step="1" ${attributes} value="${amount}">`;

  const readAmount = input => input.value ? Number(input.value) : null;

  return {amountInputHtml, readAmount, text};
})();
