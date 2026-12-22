// Qualification types in groups (the type's group `grp`, set on People): groups in the order of their first type, types
// without a group last under "Other".
// From theme-base.js: esc().
(() => {
  const groupName = item => (item.grp || '').trim();
  const hasGroups = items => items.some(groupName);

  // [{name, types}]
  window.typeGroups = types => {
    const groups = new Map();
    for (const type of types) {
      const name = groupName(type);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(type);
    }
    return [...groups]
      .sort(([name], [otherName]) => (name === '') - (otherName === ''))
      .map(([name, list]) => ({name: name || 'Other', types: list}));
  };

  // Items of qualification types (a person's qualifications, each with its type's grp, in type order) under their
  // group headings: head(name, items) gives a heading, body(items) the rows. Without any group: body(all items).
  window.inTypeGroups = (items, head, body) => {
    if (!hasGroups(items)) return body(items);
    return typeGroups(items).map(group => head(group.name, group.types) + body(group.types)).join('');
  };

  // The <option>s of a type select, in <optgroup>s once any type has a group; option(type) gives one
  window.typeOptions = (types, option) => {
    const optionsOf = list => list.map(option).join('');
    if (!hasGroups(types)) return optionsOf(types);
    return typeGroups(types)
      .map(group => `<optgroup label="${esc(group.name)}">${optionsOf(group.types)}</optgroup>`)
      .join('');
  };
})();
