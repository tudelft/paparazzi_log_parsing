// The clicks in the list and in the opened logs: data-log-action says what a link or button does, data-log on its row
// for which log; a click elsewhere in a row opens or closes the log.
// From logs-state.js: LogsState, $. From the other logs-*.js files: what an action does.
(() => {
  const logIdOf = element => Number(element.closest('[data-log]').dataset.log);
  const logOf = element => LogsDetail.logOf(logIdOf(element));

  const ACTIONS = {
    'all-settings': LogsAircraft.showAllSettings,
    'delete': button => LogsActions.remove(logOf(button)),
    'edit': element => LogsEditDialog.open(logOf(element), element.dataset.field),
    'files': button => LogsFilesDialog.open(logIdOf(button)),
    'open': (link, event) => {
      event.preventDefault();
      LogsList.open(logIdOf(link));
    },
    'reparse': button => LogsActions.reparse(logOf(button)),
    'show-log': link => LogsList.showOnly(Number(link.dataset.shownLog)),
    'use-date': button => LogsDateSuggestions.use(logIdOf(button), false),
    'use-folder-dates': button => LogsDateSuggestions.use(logIdOf(button), true),
  };

  function runAction(event) {
    const element = event.target.closest('[data-log-action]');
    if (element) ACTIONS[element.dataset.logAction](element, event);
    return !!element;
  }

  // A click on these leaves the open menus of the header and MATLAB ▾ open
  const KEPT_HERE = 'a, button[data-log-action], .settings-changes, .menu-wrap, [data-no-open]';

  $('logs').addEventListener('click', event => {
    if (event.target.closest(KEPT_HERE)) event.stopPropagation();
    if (runAction(event) || event.target.closest('a, button, select, input, [data-no-open]')) return;
    const row = event.target.closest('tr.log');
    if (row) LogsList.toggle(logIdOf(row));
  });
  $('coUploaded').addEventListener('click', runAction);
})();
