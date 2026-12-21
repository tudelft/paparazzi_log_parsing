// ⛶ Fullscreen Path & charts: ?fs=1, with the charts below the view (default) or beside it (?fslayout=side). A phone
// turned on its side goes fullscreen by itself, and back when turned upright. The browser's own fullscreen is asked for
// where it exists; else (iPhone) the page only fills the window.
// From flight-*.js: map, activeTab. From two-screens.js: TwoScreens.
window.Full = (() => {
  const landscapePhone = matchMedia('(orientation: landscape) and (max-height: 500px)');
  let isByPhone = false;  // fullscreen because the phone was turned

  const isOn = () => document.body.classList.contains('fs');
  const getParam = name => new URLSearchParams(location.search).get(name);

  function setParam(name, value) {
    const url = new URL(location.href);
    if (value == null) url.searchParams.delete(name);
    else url.searchParams.set(name, value);
    history.replaceState(history.state, '', url);
  }

  function paintLayout() {
    const isSide = getParam('fslayout') === 'side' && !TwoScreens.on();
    document.body.classList.toggle('fs-side', isSide);
    $('fsLayout').textContent = isSide ? 'Charts: beside' : 'Charts: below';
    $('fsLayout').hidden = !isOn() || TwoScreens.on();
  }

  // The view and charts take their new size
  function resizeContents() {
    requestAnimationFrame(() => {
      map?.invalidateSize();
      dispatchEvent(new Event('resize'));
    });
  }

  function setBrowserFullscreen(value) {
    if (value && document.documentElement.requestFullscreen && !document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else if (!value && document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }

  // browser: also ask the browser for fullscreen (it only allows that after a click or key)
  function set(value, {browser = true, byPhone = false} = {}) {
    if (!value && TwoScreens.on()) TwoScreens.end(true);
    const isChange = value !== isOn();
    if (isChange) isByPhone = value && byPhone;
    if (isChange || value && !isByPhone) setParam('fs', value && !isByPhone && !TwoScreens.on() ? '1' : null);
    if (isChange) {
      document.body.classList.toggle('fs', value);
      $('fsBtn').setAttribute('aria-pressed', String(value));
      $('fsBtn').title = value ? 'Leave fullscreen (F or Esc)'
        : 'Fullscreen: the view, the play bar and the charts fill the screen (F; Esc leaves)';
    }
    paintLayout();
    if (isChange && (browser || !value)) setBrowserFullscreen(value);
    resizeContents();
  }

  // The tab was changed: fullscreen belongs to Path & charts
  function tab(name) {
    if (name !== 'path') {
      if (isOn()) set(false);
    } else if (getParam('fs') === '1') {
      set(true, {browser: false});
    } else if (landscapePhone.matches) {
      set(true, {browser: false, byPhone: true});
    }
  }

  function isTypingOrMenuOpen(event) {
    if (event.target.closest('input, select, textarea, [contenteditable]')) return true;
    if (document.querySelector('dialog[open]')) return true;
    return [...document.querySelectorAll('.menu-pop')].some(menu => !menu.hidden);
  }

  $('fsBtn').onclick = () => set(!isOn());
  $('fsLayout').onclick = () => {
    setParam('fslayout', document.body.classList.contains('fs-side') ? null : 'side');
    paintLayout();
    resizeContents();
  };
  document.addEventListener('fullscreenchange', () => {
    const isLeft = !document.fullscreenElement && isOn();
    if (isLeft && !isByPhone && !TwoScreens.moving()) set(false, {browser: false});
  });
  document.addEventListener('keydown', event => {
    if (activeTab !== 'path' || event.ctrlKey || event.metaKey || event.altKey || isTypingOrMenuOpen(event)) return;
    if (event.key === 'f' || event.key === 'F') {
      event.preventDefault();
      set(!isOn());
    } else if (event.key === 'Escape' && isOn()) {
      set(false);
    }
  });
  landscapePhone.addEventListener('change', () => {
    if (activeTab !== 'path') return;
    if (landscapePhone.matches && !isOn()) set(true, {browser: false, byPhone: true});
    else if (!landscapePhone.matches && isByPhone) set(false, {browser: false});
  });
  return {set, tab};
})();
