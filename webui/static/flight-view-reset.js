// View ▾ → Default view: puts every option of the menu (also those of modules), the colours and the instruments back
// to their defaults. The default of an option is the one in its HTML (checked, selected). Shown only when something
// differs. Charts, zoom, camera, Follow and Setpoint stay.
// From flight-*.js: LayerColors, Instruments.
window.ViewReset = (() => {
  const menu = $('showMenu');
  const button = $('defaultView');

  // Not the colours: LayerColors has their defaults
  const options = () => [...menu.querySelectorAll('input[type=checkbox], select')];

  function defaultOf(option) {
    if (option.type === 'checkbox') return option.defaultChecked;
    const choices = [...option.options];
    return (choices.find(choice => choice.defaultSelected) || choices[0]).value;
  }

  const valueOf = option => option.type === 'checkbox' ? option.checked : option.value;

  // Not one that cannot be chosen for this flight
  function isChanged(option) {
    return !option.disabled && !option.hidden && valueOf(option) !== defaultOf(option);
  }

  function resetOption(option) {
    if (option.type === 'checkbox') option.checked = defaultOf(option);
    else option.value = defaultOf(option);
    option.dispatchEvent(new Event('change', {bubbles: true}));  // its own script applies and keeps it
  }

  function renderButton() {
    button.hidden = !(options().some(isChanged) || LayerColors.isChanged() || Instruments.isChanged());
  }

  // One by one: an option can enable the next (the arrow to the target and its distance)
  function reset() {
    for (const option of options()) if (isChanged(option)) resetOption(option);
    if (LayerColors.isChanged()) LayerColors.reset();
    if (Instruments.isChanged()) Instruments.reset();
    renderButton();
  }

  button.onclick = reset;
  menu.addEventListener('change', renderButton);
  menu.addEventListener('click', renderButton);  // Default colours
  $('showBtn').addEventListener('click', renderButton);
})();
