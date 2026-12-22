// What the QR code on the evidence says (administrators only; read by the server, see licence_qr.py): the chip of a
// row and the details that unfold below it. Part of the qualifications panel (qualifications.js).
// From the theme: esc, Times.
window.QualificationQr = (() => {
  const CHIP_TEXTS = {
    pending: 'QR not read yet',
    match: 'QR matches',
    differs: 'QR differs',
    none: 'No QR code',
    link: 'QR link',
    generic: 'QR: website',
    read: 'QR read',
  };
  const CHIP_TONES = {differs: 'bad', match: 'ok', link: 'ok', none: 'warn', generic: 'warn'};
  const LINE_COLORS = {
    differs: 'var(--err)',
    match: 'var(--ok)',
    link: 'var(--ok)',
    none: 'var(--warn, #9a6700)',
    generic: 'var(--warn, #9a6700)',
  };

  function chipHtml(item) {
    const qr = item.qr;
    if (!qr) return '';
    // nothing to say about a missing or unread code on a certificate that carries no number (e.g. first aid)
    const hasNoCode = ['none', 'pending'].includes(qr.status);
    if (hasNoCode && !item.requires_number && !item.number) return '';
    const text = CHIP_TEXTS[qr.status] || 'QR';
    const tip = [text, ...(qr.issues || [])].join(' · ') + ' (click for details)';
    return `<button type="button" class="qual-chip qr ${CHIP_TONES[qr.status] || ''}" data-qr="${item.id}"
      title="${esc(tip)}">${esc(text)}</button>`;
  }

  // ---- The details

  function lineText({status, authority}) {
    return {
      pending: 'QR code not read yet (Check QR codes… under Qualification types)',
      match: 'QR code matches',
      differs: 'QR code differs',
      none: 'No QR code found',
      link: `Verification link: ${authority?.name}`,
      generic: `QR code links to the ${authority?.name} website, not to this licence: look the number up there`,
      read: 'QR code with an unknown link or text',
    }[status];
  }

  const linkHtml = (url, text) => ` · <a href="${esc(url)}" target="_blank" rel="noopener noreferrer"
    title="Opens the issuing authority's page: ${esc(url)}">${esc(text)}</a>`;

  function hostOf(url) {
    try {
      return new URL(url).host;
    } catch (error) {
      return url;
    }
  }

  // A link of the issuing authority is offered, never opened automatically
  function linksHtml({authority, links}) {
    if (authority) return linkHtml(authority.link, authority.per_certificate ? 'check this licence' : 'website');
    return (links || []).map(url => linkHtml(url, `open ${hostOf(url)}`)).join('');
  }

  function contentHtml(codes) {
    if (!codes?.length) return '';
    return ` ·<details style="display:inline">
      <summary class="mute" style="display:inline;cursor:pointer"> content</summary>
      <pre style="white-space:pre-wrap;font-size:12px;margin:4px 0">${esc(codes.join('\n\n'))}</pre></details>`;
  }

  function detailsHtml({qr}) {
    const readAt = Times.dateTime(qr.checked_at, {seconds: true, label: true});
    const issues = (qr.issues || []).map(issue => ` · <span style="color:var(--err)">${esc(issue)}</span>`).join('');
    const number = qr.status === 'match' && qr.number ? ` · ${esc(qr.number)}` : '';
    return `<div style="font-size:12px"><span style="color:${LINE_COLORS[qr.status] || 'var(--mute)'}"
      title="Read ${esc(readAt)}">${esc(lineText(qr))}</span>`
      + issues + number + linksHtml(qr) + contentHtml(qr.codes) + '</div>';
  }

  return {chipHtml, detailsHtml};
})();
