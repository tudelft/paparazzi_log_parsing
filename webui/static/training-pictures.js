// The pictures of a question, side by side; a click on a picture (also in the reading material) shows it large.
// From training-state.js: $.
window.TrainingPictures = (() => {
  const url = id => `/api/trainings/images/${id}`;

  function html(ids = []) {
    if (!ids.length) return '';
    const pictures = ids.map((id, index) =>
      `<img src="${url(id)}" alt="Picture ${index + 1} of ${ids.length}" data-zoom>`);
    return `<div class="q-pics n${ids.length}">${pictures.join('')}</div>`;
  }

  document.addEventListener('click', event => {
    const picture = event.target.closest('img[data-zoom], .reading-text figure img');
    if (!picture) return;
    event.preventDefault();
    $('picBig').src = picture.src;
    $('picDialog').showModal();
  });

  return {html, url};
})();
