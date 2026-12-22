// The Datalink line of the Overview, from the link reports of the ground station and the signal of the radio.
// From flight-*.js: D.
window.LinkQuality = (() => {
  // The figures of the line itself
  function shortText(link) {
    const gaps = [link.longest_gap_s, link.longest_uplink_gap_s].filter(gap => gap != null);
    return [
      link.mean_ping_ms != null && `${Math.round(link.mean_ping_ms)} ms`,
      gaps.length && `gap ${Math.max(...gaps).toFixed(1)} s`,
      link.min_rssi_dbm != null && `${link.min_rssi_dbm} dBm`,
    ].filter(Boolean).join(' · ');
  }

  // All figures, on hover
  function fullText(link) {
    return [
      link.mean_ping_ms != null
        && `ping ${Math.round(link.mean_ping_ms)} ms avg, ${Math.round(link.max_ping_ms)} max`,
      link.longest_gap_s != null && `longest gap ${link.longest_gap_s.toFixed(1)} s`,
      link.error_pct > 0 && `${link.error_pct.toFixed(1)}% bad frames`,
      link.min_rssi_dbm != null && `weakest signal ${link.min_rssi_dbm} dBm`,
      link.min_rssi_ac_dbm != null && `${link.min_rssi_ac_dbm} dBm aircraft side`,
      link.longest_uplink_gap_s != null && `longest uplink gap ${link.longest_uplink_gap_s} s`,
      link.uplink_error_pct > 0 && `${link.uplink_error_pct.toFixed(1)}% bad uplink frames`,
    ].filter(Boolean).join(' · ');
  }

  // Orange with a warning, the one the logbook marks with "(link)"
  function html() {
    const {link, link_warning: warning} = D.entry;
    const text = link ? shortText(link) : '';
    if (!text) return '';
    const tip = fullText(link) + (warning ? ` (${warning})` : '');
    return `<span title="${esc(tip)}"${warning ? ' style="color:var(--warn)"' : ''}>${esc(text)}</span>`;
  }

  return {html};
})();
