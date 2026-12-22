// Page-level tabs: tabs is [[key, label, count?], ...]; renders accessible tab buttons (arrow keys move between them) and
// calls choose(key) on a click. Hidden when there is only one tab.
window.pageTabs = function (el, tabs, current, choose) {
  el.hidden = tabs.length < 2;
  el.setAttribute('role', 'tablist');
  el.innerHTML = tabs.map(([key, label, count]) => `<button type="button" role="tab" data-tab="${key}" aria-selected="${key === current}"
    tabindex="${key === current ? 0 : -1}">${label}${count == null ? '' : `<span class="n">${count}</span>`}</button>`).join('');
  const buttons = [...el.querySelectorAll('[role="tab"]')];
  buttons.forEach((b, i) => {
    b.onclick = () => choose(b.dataset.tab);
    b.onkeydown = e => {
      const step = {ArrowRight: 1, ArrowLeft: -1}[e.key];
      if (!step) return;
      e.preventDefault();
      const next = buttons[(i + step + buttons.length) % buttons.length];
      choose(next.dataset.tab);
      el.querySelector(`[data-tab="${next.dataset.tab}"]`)?.focus();
    };
  });
  // a row that scrolls (phones): the chosen tab in view
  const chosen = el.querySelector('[aria-selected="true"]');
  if (chosen && el.scrollWidth > el.clientWidth) el.scrollLeft = Math.max(0, chosen.offsetLeft - el.offsetLeft - 24);
};

// The page tabs head the card they show (no second heading under the tabs): moved to the top of that card, whose
// title and count (class tab-title) are hidden while the tabs show (theme.css).
window.tabsHead = function (el, card) { if (card && el.parentElement !== card) card.prepend(el); };
