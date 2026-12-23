// The Autopilot software card of the Configuration tab: the autopilot versions in the log, with links to their commit on GitHub.
// From flight-*.js: D, fmtTime().
window.FlightSoftware = (() => {
  const HASH_LENGTH = 10;  // shown of a commit

  // 60400 is 6.4.0
  function versionText(code) {
    return `${Math.floor(code / 10000)}.${Math.floor(code / 100) % 100}.${code % 100}`;
  }

  // Of `git describe`: v6.4_stable-12-g0123abc, with -dirty for local changes
  function parseDescription(description) {
    const match = description.match(/^(.*)-(\d+|none)-g([0-9a-f]{7,40})(-dirty)?$/i);
    return match && {tag: match[1], commitsAfterTag: match[2], hash: match[3]};
  }

  // What the parser (1.9.0+) found for this version: the full hash, build time and board ID when the firmware sends
  // them; the commit and repository when the GitHub lookup found them
  function firmwareOf(raw) {
    return (D.timing?.firmware || []).find(firmware => firmware.raw === raw) || {};
  }

  function linkHtml(repository, path, text) {
    return `<a href="https://github.com/${repository}/${path}" target="_blank" rel="noopener">${esc(text)}</a>`;
  }

  // Without a repository there is nothing to link to: say why instead
  function missingCommitHtml(firmware) {
    const text = firmware.resolution === 'revision_unresolved' ? 'commit not found in the configured repositories'
      : 'commit not looked up';
    return `<span class="mute" title="${esc(firmware.lookup_warning || '')}">${text}</span>`;
  }

  function commitLineHtml(firmware, git) {
    const isRepository = /^[\w.-]+\/[\w.-]+$/.test(firmware.repository || '');
    const repository = isRepository ? firmware.repository : null;
    const commit = firmware.commit || firmware.sha1 || git?.hash;
    if (!commit) return '';
    const shortHash = commit.slice(0, HASH_LENGTH);
    const parts = [`<span title="${esc(commit)}">`
      + (repository ? linkHtml(repository, 'commit/' + commit, shortHash) : esc(shortHash)) + '</span>'];
    parts.push(repository ? `in ${esc(repository)}` : missingCommitHtml(firmware));
    if (git) {
      const tag = repository ? linkHtml(repository, 'tree/' + encodeURIComponent(git.tag), git.tag) : esc(git.tag);
      const distance = git.commitsAfterTag === 'none' ? 'commit distance not recorded'
        : `${esc(git.commitsAfterTag)} commits after tag`;
      parts.push(`based on ${tag}`, distance);
    }
    return `<div>${parts.join(' · ')}</div>`;
  }

  function buildLineHtml(firmware) {
    const parts = [
      firmware.build_time_utc && `Built ${esc(fmtTime(firmware.build_time_utc))}`,
      firmware.mcu_uid && 'Board ID <span class="mono" title="Unique ID of the autopilot board">'
        + `${esc(firmware.mcu_uid)}</span>`,
    ].filter(Boolean);
    return parts.length ? `<div class="mute">${parts.join(' · ')}</div>` : '';
  }

  const DIRTY_TAG = ' <span class="tag uncertain">Local changes (dirty)</span>';
  const DIRTY_NOTE = '<div class="mute">The working tree had local changes; this commit does not include those '
    + 'changes.</div>';

  // raw: the version code and its description, as in 60400 "v6.4_stable-12-g0123abc"
  function versionHtml(raw) {
    const match = String(raw).match(/^(\d+)\s+(.+)$/);
    if (!match) return `<div class="mono">${esc(raw)}</div>`;
    const version = versionText(Number(match[1]));
    const description = match[2].replace(/^"(.*)"$/, '$1');
    const isDirty = description.endsWith('-dirty');
    const firmware = firmwareOf(raw);
    return `<div style="margin-bottom:12px">
      <div><strong>Paparazzi ${esc(version)}</strong>${isDirty ? DIRTY_TAG : ''}</div>
      <div class="mono">${esc(description)}</div>
      ${commitLineHtml(firmware, parseDescription(description))}
      ${buildLineHtml(firmware)}
      ${isDirty ? DIRTY_NOTE : ''}
      <details><summary>Raw version message</summary><code>${esc(raw)}</code></details>
    </div>`;
  }

  const FROM_GCS_NOTE = '<div class="mute">The aircraft did not send AUTOPILOT_VERSION; this is the Paparazzi version '
    + 'from the GCS log header.</div>';

  function render() {
    const versions = D.autopilot_versions.map(versionHtml).join('');
    $('versions').innerHTML = versions + (D.autopilot_versions_from_gcs ? FROM_GCS_NOTE : '')
      || '<span class="mute">No autopilot version recorded in this log.</span>';
  }

  return {render};
})();
