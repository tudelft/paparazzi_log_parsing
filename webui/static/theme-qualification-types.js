// Qualification types in groups (the type's group, set on People): groups in the order of their first type, types
// without a group last under "Other". typeOptions gives <option>s, in <optgroup>s once any type has a group.
window.typeGroups = types => {
  const groups = new Map();
  for (const t of types) {
    const name = (t.grp || '').trim();
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(t);
  }
  return [...groups].sort(([a], [b]) => (a === '') - (b === '')).map(([name, list]) => ({name: name || 'Other', types: list}));
};
// Items of qualification types (a person's qualifications, each with its type's grp, in type order) under their
// group headings: head(name, items) gives a heading, body(items) the rows. Without any group: body(all items).
window.inTypeGroups = (items, head, body) => !items.some(i => (i.grp || '').trim()) ? body(items)
  : window.typeGroups(items).map(g => head(g.name, g.types) + body(g.types)).join('');
window.typeOptions = (types, option) => {
  if (!types.some(t => (t.grp || '').trim())) return types.map(option).join('');
  return window.typeGroups(types).map(g => `<optgroup label="${esc(g.name)}">${g.types.map(option).join('')}</optgroup>`).join('');
};
