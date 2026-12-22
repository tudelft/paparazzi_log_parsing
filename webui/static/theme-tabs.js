// Page-level tabs. tabs is [[key, label, count?], ...]; choose(key) is called on a click or with the arrow keys.
// Hidden when there is only one tab.
(() => {
  const SCROLL_MARGIN_PX = 24;

  function tabHtml([key, label, count], current) {
    const isCurrent = key === current;
    const countHtml = count == null ? '' : `<span class="n">${count}</span>`;
    return `<button type="button" role="tab" data-tab="${key}" aria-selected="${isCurrent}"
      tabindex="${isCurrent ? 0 : -1}">${label}${countHtml}</button>`;
  }

  window.pageTabs = function (element, tabs, current, choose) {
    element.hidden = tabs.length < 2;
    element.setAttribute('role', 'tablist');
    element.innerHTML = tabs.map(tab => tabHtml(tab, current)).join('');
    const buttons = [...element.querySelectorAll('[role="tab"]')];
    buttons.forEach((button, index) => {
      button.onclick = () => choose(button.dataset.tab);
      button.onkeydown = event => {
        const step = {ArrowRight: 1, ArrowLeft: -1}[event.key];
        if (!step) return;
        event.preventDefault();
        const {tab} = buttons[(index + step + buttons.length) % buttons.length].dataset;
        choose(tab);
        element.querySelector(`[data-tab="${tab}"]`)?.focus();  // the page may have drawn the tabs again
      };
    });
    scrollToChosen(element);
  };

  // A row that scrolls (phones): the chosen tab in view
  function scrollToChosen(element) {
    const chosen = element.querySelector('[aria-selected="true"]');
    if (!chosen || element.scrollWidth <= element.clientWidth) return;
    element.scrollLeft = Math.max(0, chosen.offsetLeft - element.offsetLeft - SCROLL_MARGIN_PX);
  }

  // The page tabs head the card they show (no second heading under the tabs): moved to the top of that card, whose
  // title and count (class tab-title) are hidden while the tabs show (theme.css).
  window.tabsHead = function (element, card) {
    if (card && element.parentElement !== card) card.prepend(element);
  };
})();
