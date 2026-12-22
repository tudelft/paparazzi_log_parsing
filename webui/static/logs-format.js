// Durations, distances and file sizes as text.
window.LogsFormat = (() => {
  const twoDigits = number => String(number).padStart(2, '0');

  function duration(seconds) {
    if (seconds == null) return '';
    if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h ${twoDigits(Math.floor(seconds % 3600 / 60))}m`;
    return `${Math.floor(seconds / 60)}m ${twoDigits(Math.round(seconds % 60))}s`;
  }

  function distance(meters) {
    if (meters == null) return '';
    if (meters < 1000) return `${Math.round(meters)} m`;
    return `${(meters / 1000).toFixed(meters >= 10000 ? 1 : 2)} km`;
  }

  // Always in MB or GB, so the sizes in the list compare at a glance
  const size = bytes => bytes > 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${(bytes / 1e6).toFixed(1)} MB`;

  return {distance, duration, size};
})();
