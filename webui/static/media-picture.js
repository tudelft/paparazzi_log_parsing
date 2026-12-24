// Brightness and contrast of a video window, set with sliders in its ⋯ menu. Only how it is shown, not the file;
// remembered per video in this browser. Also used in a browser window of its own (media-windows.js).
window.MediaPicture = (() => {
  const STORAGE_KEY = 'flightVideoPicture';  // {video id: {brightness, contrast}}, only the changed videos
  const UNCHANGED = {brightness: 100, contrast: 100};  // [%]
  const SLIDERS = [
    {name: 'brightness', label: 'Brightness', min: 50, max: 400},
    {name: 'contrast', label: 'Contrast', min: 50, max: 200},
  ];

  const pictures = readSaved();

  function readSaved() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
    } catch {
      return {};
    }
  }
  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(pictures));
    } catch { /* storage is full or off: kept until the page closes */ }
  }

  const pictureOf = file => ({...UNCHANGED, ...pictures[file.id]});
  const isChanged = ({brightness, contrast}) => brightness !== UNCHANGED.brightness || contrast !== UNCHANGED.contrast;

  function apply(file, body) {  // on the picture's frame, so a 360° canvas that is added later has it too
    const picture = pictureOf(file);
    const filter = `brightness(${picture.brightness}%) contrast(${picture.contrast}%)`;
    body.style.setProperty('--picture', isChanged(picture) ? filter : 'none');
  }

  // ---- In the ⋯ menu
  function slidersHtml(file) {
    const picture = pictureOf(file);
    return `<div class="ms-picture" title="Only how this browser shows the video; the file stays as it is">
      ${SLIDERS.map(slider => sliderHtml(slider, picture[slider.name])).join('')}
      <button type="button" class="ext-item" data-picture-reset>Reset picture</button></div>`;
  }
  const sliderHtml = ({name, label, min, max}, value) => `<label>
    <span>${label}</span>
    <input type="range" data-picture="${name}" min="${min}" max="${max}" step="5" value="${value}">
    <output></output></label>`;

  function setUpSliders(menu, file, onChange) {
    const inputs = [...menu.querySelectorAll('[data-picture]')];
    const reset = menu.querySelector('[data-picture-reset]');
    const showValues = () => {
      const picture = pictureOf(file);
      for (const input of inputs) {
        const value = picture[input.dataset.picture];
        input.value = value;
        input.nextElementSibling.textContent = `${value}%`;
      }
      reset.disabled = !isChanged(picture);
    };
    const change = picture => {
      if (isChanged(picture)) pictures[file.id] = picture;
      else delete pictures[file.id];
      save();
      showValues();
      onChange();
    };
    for (const input of inputs) {
      input.oninput = () => change({...pictureOf(file), [input.dataset.picture]: +input.value});
    }
    reset.onclick = () => change(UNCHANGED);
    showValues();
  }

  return {apply, slidersHtml, setUpSliders};
})();
