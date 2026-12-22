// The foot of a list: rows per page and the page numbers. Pages use them as viewState.rowsPager and viewState.pager.
window.ListPager = (() => {
  const ROW_SIZES = [20, 50, 100, 200];  // the same on every list: 20 by default
  const NEIGHBOURS = 2;  // page numbers shown on both sides of the current one

  const arrow = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
    aria-hidden="true"><path d="${path}"/></svg>`;
  const PREVIOUS_ICON = arrow('m15 6-6 6 6 6');
  const NEXT_ICON = arrow('m9 6 6 6-6 6');

  const rowSize = value => ROW_SIZES.includes(Number(value)) ? Number(value) : ROW_SIZES[0];

  // "Rows per page" and the pages, in an empty element (hidden while everything fits on one page of the smallest
  // size). changeSize(size) is called with the chosen size; the caller goes back to page 1.
  function rowsPager(element, page, size, total, changePage, changeSize) {
    element.classList.add('rows-pager');
    if (!element.querySelector(':scope > select')) {
      const options = ROW_SIZES.map(rows => `<option>${rows}</option>`).join('');
      element.innerHTML = `<span class="mute">Rows per page</span><select aria-label="Rows per page">${
        options}</select><div class="navigation-pages"></div>`;
      element.querySelector('select').onchange = event => element._changeSize(Number(event.target.value));
    }
    element._changeSize = changeSize;
    element.querySelector(':scope > select').value = String(size);
    element.hidden = total <= ROW_SIZES[0] && size === ROW_SIZES[0];
    pager(element.querySelector('.navigation-pages'), page, size, total, changePage);
  }

  // The first and last page and the ones around the current page
  function shownPages(current, last) {
    const pages = new Set([1, last]);
    for (let page = current - NEIGHBOURS; page <= current + NEIGHBOURS; page++) pages.add(page);
    return [...pages].filter(page => page >= 1 && page <= last).sort((a, b) => a - b);
  }

  function stepButton(label, page, isDisabled, icon) {
    return `<button type="button" class="page-step" aria-label="${label}" title="${label}" data-page="${page}"${
      isDisabled ? ' disabled' : ''}>${icon}</button>`;
  }

  function currentInput(current, last) {
    const label = 'Current page — type a page number';
    return `<input type="number" aria-label="${label}" aria-current="page" title="${label} (1–${last})" min="1"
      max="${last}" value="${current}" required>`;
  }

  function numbersHtml(current, last) {
    return shownPages(current, last).map((page, index, pages) => {
      const gap = index && page > pages[index - 1] + 1 ? '<span>…</span>' : '';
      const number = page === current
        ? currentInput(current, last)
        : `<button type="button" class="page-number" aria-label="Page ${page}" data-page="${page}">${page}</button>`;
      return gap + number;
    }).join('');
  }

  // page: from 0, also in change(page); the pages shown and data-page count from 1
  function pager(element, page, size, total, change) {
    const last = Math.max(1, Math.ceil(total / size));
    const current = Math.min(last, page + 1);
    const pageState = `${current}:${size}:${total}`;
    // unchanged while someone uses it: keep the focus
    if (element.dataset.pageState === pageState && element.contains(document.activeElement)) return;
    element.dataset.pageState = pageState;
    const firstRow = total ? (current - 1) * size + 1 : 0;
    const lastRow = Math.min(current * size, total);
    element.innerHTML = stepButton('Previous page', current - 1, current === 1, PREVIOUS_ICON)
      + numbersHtml(current, last)
      + stepButton('Next page', current + 1, current === last, NEXT_ICON)
      + ` <span class="mute">${firstRow}–${lastRow} of ${total}</span>`;
    for (const button of element.querySelectorAll('button')) {
      button.onclick = () => change(Number(button.dataset.page) - 1);
    }
    bindInput(element.querySelector('input'), current, change);
  }

  function bindInput(input, current, change) {
    const choose = () => {
      if (input.reportValidity() && Number(input.value) !== current) change(Number(input.value) - 1);
    };
    input.onfocus = () => input.select();
    input.onchange = choose;
    input.onkeydown = event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        choose();
      }
      if (event.key === 'Escape') {
        input.value = current;
        input.blur();
      }
    };
  }

  return {ROW_SIZES, rowSize, rowsPager, pager};
})();
