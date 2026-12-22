// The footer: the configured logos (LOGDB_FOOTER_LOGOS) and text, and the running version with a link to GitHub.
// From theme-base.js: SITE.
window.SiteFooter = (() => {
  const REPOSITORY = 'https://github.com/tudelft/paparazzi_log_parsing';

  // A logo at a whole-pixel width (its CSS height times the file's aspect ratio, rounded): a fractional width blurs
  // the edges of a small logo on a standard-resolution screen. The class day or night: theme.css shows one of them.
  function logoImage(name, className) {
    const image = document.createElement('img');
    image.alt = '';
    if (className) image.className = className;
    image.addEventListener('load', () => {
      const height = parseFloat(getComputedStyle(image).height);
      if (height && image.naturalWidth && image.naturalHeight) {
        image.style.width = Math.round(height * image.naturalWidth / image.naturalHeight) + 'px';
      }
      snapLogos();
    });
    image.src = `/logos/${encodeURIComponent(name)}.svg`;
    return image;
  }

  // Centring can still put the footer logos half a pixel off; shift them onto the screen's pixel grid.
  function snapLogos() {
    const brand = document.querySelector('#webuiVersion .brand');
    if (!brand) return;
    brand.style.transform = '';
    const pixelRatio = window.devicePixelRatio || 1;
    const left = brand.firstElementChild ? brand.firstElementChild.getBoundingClientRect().left * pixelRatio : 0;
    const shift = (Math.round(left) - left) / pixelRatio;
    if (Math.abs(shift) > 0.01) brand.style.transform = `translateX(${shift}px)`;
  }

  function logo(item) {
    const holder = document.createElement(item.href ? 'a' : 'span');
    if (item.href) {
      Object.assign(holder, {href: item.href, target: '_blank', rel: 'noopener noreferrer', title: item.href});
    }
    holder.className = 'logo-' + item.name;
    holder.append(logoImage(item.name, 'day'), logoImage(item.night, 'night'));
    return holder;
  }

  // For example "Web UI · v5.85.2 + 3 commits · 1a2b3c4d (modified)"
  function versionText({tag, commits_since_tag: ahead, commit, modified}) {
    const commits = ahead ? ` + ${ahead} commit${ahead === 1 ? '' : 's'}` : '';
    const release = tag ? tag.replace(/^webui-/, '') : '';
    return `Web UI · ${release ? release + commits + ' · ' : ''}${commit.slice(0, 8)}${modified ? ' (modified)' : ''}`;
  }

  function versionLink(version) {
    const link = document.createElement('a');
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    if (!version?.commit) {
      link.href = REPOSITORY;
      link.textContent = 'GitHub · Web UI version unavailable';
      link.title = 'The running revision could not be determined. Open the project on GitHub.';
      return link;
    }
    const changes = version.modified ? ' with local tracked changes' : '';
    link.href = `${REPOSITORY}/commit/${version.commit}`;
    link.textContent = versionText(version);
    link.title = `Running revision: ${version.commit}${changes}. Recorded at server startup. View on GitHub.`;
    return link;
  }

  function createFooter() {
    const footer = document.createElement('footer');
    footer.id = 'webuiVersion';
    document.body.appendChild(footer);
    return footer;
  }

  // version: webui_version of /api/me; null while it is not known
  function paint(version) {
    const footer = document.getElementById('webuiVersion') || createFooter();
    const credit = document.createElement('div');
    credit.append((SITE.footer_text || SITE.name) + ' · ', versionLink(version));
    const brand = document.createElement('div');
    brand.className = 'brand';
    brand.append(...(SITE.footer_logos || []).map(logo));
    footer.replaceChildren(...(brand.childElementCount ? [brand] : []), credit);
  }

  window.addEventListener('resize', snapLogos);

  return {logoImage, paint};
})();
