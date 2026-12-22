// Day and night mode, chosen per browser; and the site's icon in the browser tab.
// The class is set while the page loads, before anything is drawn, so a page never flashes in the wrong mode.
(() => {
  const KEY = 'logdbNight';

  const icon = document.createElement('link');
  icon.rel = 'icon';
  icon.type = 'image/svg+xml';
  icon.href = '/favicon.svg?v=2';  // bump when the icon changes; browsers cache it hard
  document.head.appendChild(icon);

  try {
    if (localStorage.getItem(KEY) === '1') document.documentElement.classList.add('night');
  } catch (error) {}

  // Pages that draw in their own colours (charts, maps) listen to nightchange on window
  window.toggleNight = function () {
    const isNight = document.documentElement.classList.toggle('night');
    try {
      localStorage.setItem(KEY, isNight ? '1' : '0');
    } catch (error) {}
    window.dispatchEvent(new Event('nightchange'));
  };
})();
