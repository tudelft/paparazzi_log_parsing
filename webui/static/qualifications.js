// Private qualification management: the qualifications of one person with Add, review and delete, shared by My account
// and the person dialog and page of administrators (person-panel.js). Use: new QualificationManager(...).load().
// Loaded after its parts, qualification-*.js. From them: QualificationAdmin, QualificationEvidence, QualificationRow,
// QualificationUpload. From the theme: esc, inTypeGroups.
window.QualificationManager = (() => {
  const SEARCH_FROM = 7;  // items: fewer need no search field

  const ENDED = ['superseded', 'rejected', 'withdrawn', 'revoked'];
  const isOld = item => ENDED.includes(item.status) || (item.status === 'approved' && item.expired);
  const endOf = item => String(item.valid_until || item.submitted_at || '');

  // "Show older" is kept in the URL (qual_older=1) so Back returns to the same view
  const isOlderShown = () => new URLSearchParams(location.search).get('qual_older') === '1';

  function setOlderShown(isShown) {
    const params = new URLSearchParams(location.search);
    if (isShown) params.set('qual_older', '1');
    else params.delete('qual_older');
    const query = params.toString();
    history.replaceState(history.state, '', location.pathname + (query && `?${query}`) + location.hash);
  }

  // ---- HTML

  const helpHtml = `<details class="qual-help"><summary>Help</summary><p>Current approvals and pending submissions
    come first; expired, earlier, rejected, withdrawn and revoked ones are under Show older, newest first, so past
    flights can be checked. Only the linked person and administrators can see these records and files.
    Hover over a qualification for its dates, file and review; click its name to open the evidence.</p></details>`;

  const groupHeadHtml = (name, list) =>
    `<div class="qual-group-head" data-group-head>${esc(name)} <span class="count">${list.length}</span></div>`;

  function headHtml(manager, currentCount, canAdd) {
    const search = manager.data.items.length >= SEARCH_FROM
      ? `<input type="search" data-qual-search placeholder="Search" aria-label="Search qualifications"
          value="${esc(manager.query)}">` : '';
    return `<div class="qual-head"><h3>${esc(manager.title)} <span class="count">${currentCount}</span></h3>
      ${search}
      <span class="qual-head-fill"></span>
      ${canAdd ? '<button type="button" data-open-upload>Add qualification</button>' : ''}
      ${helpHtml}</div>`;
  }

  function olderHtml(older, rowHtml) {
    if (!older.length) return '';
    const isShown = isOlderShown();
    const buttonText = `${isShown ? 'Hide' : 'Show'} ${older.length} older`;
    return `<button type="button" class="link-button" data-older>${buttonText}</button>
      <div class="qual-list" data-list data-older-list${isShown ? '' : ' hidden'}>${older.map(rowHtml).join('')}</div>`;
  }

  const auditHtml = userId => `<p class="mute">Qualification history (submissions, reviews, revocations, date
    corrections, deletions):
    <a href="/audit?area=qualifications&amp;period=all&amp;person=${userId}">Audit log</a>.</p>`;

  function panelHtml(manager, types) {
    const {items} = manager.data;
    const current = items.filter(item => !isOld(item));
    const older = items.filter(isOld).sort((a, b) => endOf(b).localeCompare(endOf(a)));
    const rowHtml = item => QualificationRow.html(item, manager.isAdmin);
    const list = window.inTypeGroups(current, groupHeadHtml, group => group.map(rowHtml).join(''));
    const canAdd = types.length > 0;
    return `<div data-error role="alert" style="color:var(--err);overflow-wrap:anywhere"></div>
      ${headHtml(manager, current.length, canAdd)}
      <div class="qual-list" data-list>${list || '<p class="mute">None recorded.</p>'}</div>
      ${olderHtml(older, rowHtml)}
      ${canAdd ? QualificationUpload.html(manager, types)
        : '<p class="mute">An admin must first add a qualification type on People.</p>'}
      ${manager.isAdmin ? QualificationAdmin.html(manager) + auditHtml(manager.userId) : ''}`;
  }

  // ---- Search

  // A group heading shows only while one of its rows does
  function hasShownRow(head) {
    for (let row = head.nextElementSibling; row && !row.matches('[data-group-head]'); row = row.nextElementSibling) {
      if (!row.hidden) return true;
    }
    return false;
  }

  function filterRows(manager) {
    const words = manager.query.toLowerCase().split(/\s+/).filter(Boolean);
    manager.findAll('[data-row]').forEach(row => {
      row.hidden = !words.every(word => row.dataset.search.includes(word));
    });
    manager.findAll('[data-group-head]').forEach(head => { head.hidden = !hasShownRow(head); });
    const olderList = manager.find('[data-older-list]');
    if (words.length && olderList) olderList.hidden = false;
  }

  // ---- The panel of one person

  return class {
    // changed() runs after each change here; set name (of the person, for an administrator) and title before load()
    constructor(element, userId, isAdmin, changed = () => {}) {
      Object.assign(this, {element, userId, isAdmin, changed});
      this.title = 'Qualifications';
      this.name = '';
      this.query = '';
      this.readEvidence = QualificationEvidence.readerFor(this);
    }

    find(selector) {
      return this.element.querySelector(selector);
    }

    findAll(selector) {
      return this.element.querySelectorAll(selector);
    }

    async request(url, options) {
      const response = await fetch(url, options);
      if (response.status === 401) {
        location.href = '/login';
        throw new Error('Please sign in again.');
      }
      const data = await response.json().catch(() => {
        throw new Error(`Invalid server response (${response.status}). Reload before retrying.`);
      });
      if (response.ok) return data;
      throw Object.assign(new Error(data.error || 'Qualification request failed.'), {status: response.status});
    }

    async read() {
      this.data = await this.request(`/api/users/${this.userId}/qualifications`);
      this.render();
    }

    async load() {
      try {
        await this.read();
      } catch (error) {
        this.element.textContent = error.message;
      }
    }

    render() {
      const types = this.data.types.filter(type => type.active);
      this.element.innerHTML = panelHtml(this, types);
      this.bindList();
      QualificationAdmin.bind(this);
      if (types.length) QualificationUpload.bind(this, types);
    }

    bindList() {
      const olderButton = this.find('[data-older]');
      if (olderButton) {
        olderButton.onclick = () => {
          setOlderShown(!isOlderShown());
          this.render();
        };
      }
      this.findAll('[data-qr]').forEach(button => {
        const details = this.find(`[data-qr-detail="${button.dataset.qr}"]`);
        button.onclick = () => { details.hidden = !details.hidden; };
      });
      const search = this.find('[data-qual-search]');
      if (search) {
        search.oninput = () => {
          this.query = search.value;
          filterRows(this);
        };
      }
      filterRows(this);
    }

    // On the panel and in its dialogs: only one of them is in view
    showError(message) {
      const panelBox = this.find('[data-error]');
      if (panelBox) panelBox.textContent = message;
      this.findAll('[data-dialog-error]').forEach(box => {
        box.textContent = message;
        box.hidden = !message;
      });
    }

    // Sends a change, then reads the list again; the buttons are off meanwhile
    async mutate(url, options) {
      const buttons = this.findAll('button');
      buttons.forEach(button => { button.disabled = true; });
      this.showError('');
      try {
        await this.request(url, options);
        await this.read();
        await this.changed();
      } catch (error) {
        const isNetworkError = error instanceof TypeError;
        this.showError(isNetworkError ? 'Network error. Reload the submission list before retrying.' : error.message);
      } finally {
        buttons.forEach(button => { button.disabled = false; });
      }
    }
  };
})();
