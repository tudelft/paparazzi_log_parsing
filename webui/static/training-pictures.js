// Pictures of the questions and the reading material.
// Pictures: a question's side by side (compact); a click on any picture (also in the reading) shows it large.
const picURL = id => '/api/trainings/images/' + id;
function picsHTML(ids) {
  const n = (ids || []).length;
  return n ? `<div class="q-pics n${n}">${ids.map((id, i) => `<img src="${picURL(id)}" alt="Picture ${i + 1} of ${n}" data-zoom>`).join('')}</div>` : '';
}
document.addEventListener('click', e => {
  const img = e.target.closest('img[data-zoom], .reading-text figure img');
  if (!img) return;
  e.preventDefault();
  $('picBig').src = img.src;
  $('picDialog').showModal();
});
