// The named configurations on the Configuration tab of an aircraft (aircraft-configuration.js): what each has, and its
// flights and time.
// From aircraft-configuration-dialogs.js: ConfigurationDialogs. From aircraft-part-value.js: PartValue.
// From theme.js: esc(), Times.
window.NamedConfigurations = (() => {
  const partsText = parts => parts.map(line => `${line.part} ${PartValue.text(line)}`).join(' · ');

  // The checklist's "B7: Four batteries" as the start of a new configuration
  function ofAnswer(answer) {
    const [name, ...description] = answer.split(':');
    return {name: name.trim(), description: description.join(':').trim()};
  }

  const boldName = ({name, description}) => `<b>${esc(name)}</b>${description ? ' ' + esc(description) : ''}`;

  function nameHtml(row) {
    if (row.id) return boldName(row);
    if (row.unknown) return `Unknown configuration: ${boldName(ofAnswer(row.unknown))}`;
    return '<span class="mute">Not set</span>';
  }

  function titleOf(row) {
    if (row.id) return ConfigurationDialogs.fullName(row);
    return row.unknown ? `The checklist of these flights says ${row.unknown}; add it to give it its values` : '';
  }

  function buttonHtml(row) {
    if (row.id) return `<button type="button" class="sec" data-edit-configuration="${row.id}">Edit</button>`;
    return row.unknown
      ? `<button type="button" class="sec" data-add-unknown="${esc(row.unknown)}">Add</button>` : '';
  }

  function rowHtml(row, canChange, timeText) {
    const parts = partsText(row.parts || []);
    return `<tr><td title="${esc(titleOf(row))}">${nameHtml(row)}
        <div class="mute phone-only">${esc(parts)}</div></td>
      <td class="wide-only" title="${esc(parts)}">${esc(parts)}</td>
      <td class="wide-only" title="${esc(Times.dateTime(row.last))}">${esc(Times.date(row.last))}</td>
      <td class="num">${row.flights || ''}</td><td class="num">${timeText(row)}</td>
      <td class="row-edit">${canChange ? buttonHtml(row) : ''}</td></tr>`;
  }

  // hasRows: whether there is one to set
  function buttonsHtml(hasRows) {
    const set = hasRows ? '<button type="button" class="sec" data-set-configuration>Set on flights</button>' : '';
    return `<span class="row" style="margin-left:auto">${set}
      <button type="button" class="${hasRows ? 'sec' : 'primary'}" data-add-configuration>Add configuration</button>
      </span>`;
  }

  // '' without configurations for who may not add one. timeText(row): its flight time
  function html({configurations: rows, can_change: canChange}, timeText) {
    if (!rows.length && !canChange) return '';
    const table = `<table class="aircraft-table">
      <colgroup><col style="width:28%"><col><col style="width:100px"><col style="width:64px"><col style="width:76px">
        <col style="width:64px"></colgroup>
      <thead><tr><th>Configuration</th><th class="wide-only">What it has</th><th class="wide-only">Last flown</th>
        <th class="num">Flights</th><th class="num">Time</th><th></th></tr></thead>
      <tbody>${rows.map(row => rowHtml(row, canChange, timeText)).join('')}</tbody></table>`;
    const none = `<p class="mute" style="margin:0">For an aircraft that switches between setups: give each a name and
      set it on its flights, or choose it in the PprzGCS checklist.</p>`;
    return `<div class="bar" style="margin-bottom:8px"><h2 style="margin:0">Configurations</h2>
        ${canChange ? buttonsHtml(rows.some(({id}) => id)) : ''}</div>
      ${rows.length ? table : none}`;
  }

  const BUTTONS = '[data-edit-configuration], [data-add-unknown], [data-add-configuration], [data-set-configuration]';

  // Whether the click was on a button here
  function onClick(event, page, {configurations, hardware}) {
    const button = event.target.closest(BUTTONS);
    if (!button) return false;
    const rows = configurations.filter(({id}) => id);
    const names = [...hardware.map(({part}) => part), ...rows.flatMap(({parts}) => parts.map(({part}) => part))];
    const dialogs = ConfigurationDialogs.of(page, rows, [...new Set(names)]);
    const {editConfiguration: id, addUnknown: answer} = button.dataset;
    if (id) dialogs.openEdit(rows.find(row => row.id === Number(id)));
    else if (answer) dialogs.openEdit(ofAnswer(answer));
    else if (button.matches('[data-add-configuration]')) dialogs.openEdit();
    else dialogs.openSet();
    return true;
  }

  return {html, onClick};
})();
