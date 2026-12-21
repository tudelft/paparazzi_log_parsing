// Fullscreen Path & charts.

// ⛶ Fullscreen Path & charts: ?fs=1, charts below the view (default) or beside it (?fslayout=side). A phone turned on its
// side goes fullscreen by itself (and back when turned upright). The browser's own fullscreen is asked for when it can.
window.Full = (() => {  // window: selectTab runs before this line on load
  let auto = false;
  const landscapePhone = matchMedia('(orientation: landscape) and (max-height: 500px)');
  const setParam = (name, value) => {
    const url = new URL(location.href);
    value == null ? url.searchParams.delete(name) : url.searchParams.set(name, value);
    history.replaceState(history.state, '', url);
  };
  const on = () => document.body.classList.contains('fs');
  function layout() {
    const side = new URLSearchParams(location.search).get('fslayout') === 'side' && !TwoScreens.on();
    document.body.classList.toggle('fs-side', side);
    $('fsLayout').textContent = side ? 'Charts: beside' : 'Charts: below';
  }
  function settle() {  // the view and charts take their new size
    requestAnimationFrame(() => { map?.invalidateSize(); dispatchEvent(new Event('resize')); });
  }
  function set(value, {browser = true, byPhone = false} = {}) {
    if (!value && TwoScreens.on()) TwoScreens.end(true);
    if (value === on()) {
      if (value && !auto) setParam('fs', TwoScreens.on() ? null : '1');
      layout(); $('fsLayout').hidden = !value || TwoScreens.on(); settle(); return;
    }
    auto = value && byPhone;
    document.body.classList.toggle('fs', value);
    $('fsBtn').setAttribute('aria-pressed', String(value));
    $('fsBtn').title = value ? 'Leave fullscreen (F or Esc)' : 'Fullscreen: the view, the play bar and the charts fill the screen (F; Esc leaves)';
    $('fsLayout').hidden = !value || TwoScreens.on();
    setParam('fs', value && !byPhone && !TwoScreens.on() ? '1' : null);
    layout();
    if (browser && value && document.documentElement.requestFullscreen && !document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});  // not everywhere (iPhone): the page fills the window instead
    } else if (!value && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    settle();
  }
  $('fsBtn').onclick = () => set(!on());
  $('fsLayout').onclick = () => {
    setParam('fslayout', document.body.classList.contains('fs-side') ? null : 'side');
    layout(); settle();
  };
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && on() && !auto && !TwoScreens.moving()) set(false, {browser: false}); });
  document.addEventListener('keydown', e => {
    if (activeTab !== 'path' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, select, textarea, [contenteditable]')) return;
    if (document.querySelector('dialog[open]') || [...document.querySelectorAll('.menu-pop')].some(m => !m.hidden)) return;
    if (e.key === 'f' || e.key === 'F') { e.preventDefault(); set(!on()); }
    else if (e.key === 'Escape' && on()) set(false);
  });
  landscapePhone.addEventListener('change', () => {
    if (activeTab !== 'path') return;
    if (landscapePhone.matches && !on()) set(true, {browser: false, byPhone: true});
    else if (!landscapePhone.matches && auto) set(false, {browser: false});
  });
  return {
    set,
    tab(name) {  // selectTab: fullscreen belongs to Path & charts
      if (name !== 'path') { if (on()) set(false); return; }
      if (new URLSearchParams(location.search).get('fs') === '1') set(true, {browser: false});
      else if (landscapePhone.matches) set(true, {browser: false, byPhone: true});
    },
  };
})();
