// Operator and category of the team's flights: empty = the default, from the first project, else the location (the one
// that is not OPEN / not our own operator wins), else our own operator and OPEN. Choices that need a qualification
// you lack are disabled; the server also checks the PIC.
let planChoice = null;
function planDefaults() {
  const f = $('planForm'), slot = plan && plan.slot;
  const project = ops.projects.find(x => x.id === planProjects[0]) || {name: planProjectNames[planProjects[0]]};
  const place = (slot ? slot.geometry : ops.places.find(x => x.id === +f.place_id.value)) || {};
  const day = (slot ? slot.start : f.start.value).slice(0, 10);
  const own = planChoice.operators.find(o => o.own);
  const opName = id => { const o = planChoice.operators.find(x => x.id === id); return o ? operatorLabel(o) : '?'; };
  let operator = own ? `Default: ${operatorLabel(own)}` : 'Default: our own operator';
  const pOp = project.operator_id, lOp = place.operator_id;
  if (pOp && !(own && pOp === own.id && lOp && lOp !== own.id)) operator = `Default: ${opName(pOp)} (from ${project.name})`;
  else if (lOp) operator = `Default: ${opName(lOp)} (from ${place.name})`;
  const auth = id => planChoice.authorisations.find(a => a.id === id);
  const valid = id => { const a = auth(id); return !a || ((a.valid_from || '') <= day && day <= (a.valid_until || '9999')); };
  const text = o => (o.category === 'national' ? 'National rules' : CATEGORY_LABELS[o.category]) + (o.authorisation_id && auth(o.authorisation_id) ? ' · ' + auth(o.authorisation_id).name : '');
  const pCat = project.category && valid(project.authorisation_id) ? project : null;
  const lCat = place.category && valid(place.authorisation_id) ? place : null;
  let category = 'Default: OPEN';
  if (pCat && !(pCat.category === 'open' && lCat && lCat.category !== 'open')) category = `Default: ${text(pCat)} (from ${project.name})`;
  else if (lCat) category = `Default: ${text(lCat)} (from ${place.name})`;
  return {operator, category, day};
}
function paintChoice() {
  if (!planChoice) return;
  const f = $('planForm'), team = plan && plan.team;
  const opValue = f.operator_id.dataset.ready ? f.operator_id.value : String(team && team.operator_id || '');
  const catValue = f.category.dataset.ready ? f.category.value : team ? categoryValue(team) : '';
  const d = planDefaults();
  f.operator_id.innerHTML = `<option value="">${esc(d.operator)}</option>` + planChoice.operators.map(o => {
    const blocked = o.may_choose === false && String(o.id) !== opValue;
    return `<option value="${o.id}"${blocked ? ' disabled' : ''}>${esc(operatorLabel(o))}${blocked ? ' (qualification needed)' : ''}</option>`;
  }).join('');
  const usable = planChoice.authorisations.filter(a => 'auth:' + a.id === catValue
    || ((a.valid_from || '') <= d.day && d.day <= (a.valid_until || '9999')));  // valid on the slot's day
  f.category.innerHTML = `<option value="">${esc(d.category)}</option>` + categoryOptions(usable, catValue, planChoice.mayCategory);
  f.operator_id.value = opValue;
  f.category.value = catValue;
  f.operator_id.dataset.ready = f.category.dataset.ready = '1';
}
