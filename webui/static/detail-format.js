// Durations, distances, file sizes and counts as text, and the building blocks of the details of an item.
// From the theme: esc.
window.DetailFormat = (() => {
  const twoDigits = number => String(number).padStart(2, '0');

  // "12h 05m", also for no time at all
  function hours(seconds) {
    const total = Math.max(0, Math.round(seconds || 0));
    return `${Math.floor(total / 3600)}h ${twoDigits(Math.floor(total % 3600 / 60))}m`;
  }

  // "5m 03s"
  function duration(seconds) {
    if (seconds == null) return '';
    const total = Math.round(seconds);  // first, or 299.6 s would read "4m 60s"
    return `${Math.floor(total / 60)}m ${twoDigits(total % 60)}s`;
  }

  function distance(meters) {
    if (meters == null) return '';
    if (meters < 1000) return `${Math.round(meters)} m`;
    return `${(meters / 1000).toFixed(meters >= 10000 ? 1 : 2)} km`;
  }

  function size(bytes) {
    if (bytes == null) return '';
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
    if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
    return `${Math.round(bytes / 1e3)} kB`;
  }

  // "1 flight", "3 flights"
  const counted = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

  // ---- Details of an item

  // A row of the details, left out when it has no value
  const infoRow = (label, html) => html == null || html === '' ? '' : `<span>${esc(label)}</span><span>${html}</span>`;

  const countHtml = count => `<span class="detail-count">· ${count}</span>`;

  const chipLink = (url, html, title) =>
    `<a class="project-chip" href="${url}"${title ? ` title="${esc(title)}"` : ''}>${html}</a>`;

  const FIRST_CHIPS = 5;

  // Chips under a title with their number: the first ones, the others under Show all
  function chipSection(title, chips) {
    const more = chips.length > FIRST_CHIPS
      ? `<details><summary>Show all ${chips.length}</summary>
          <div class="detail-chips">${chips.slice(FIRST_CHIPS).join('')}</div></details>`
      : '';
    return `<h3 class="detail-label">${esc(title)} ${countHtml(chips.length)}</h3>
      <div class="detail-chips">${chips.slice(0, FIRST_CHIPS).join('') || '<span class="mute">None</span>'}</div>
      ${more}`;
  }

  return {chipLink, chipSection, countHtml, counted, distance, duration, hours, infoRow, size};
})();
