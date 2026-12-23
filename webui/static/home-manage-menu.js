// Manage ▾ (admins): opens on a click, closes on a click elsewhere or Escape.
$('manageBtn').onclick = e => { e.stopPropagation(); const open = $('manageMenu').hidden; $('manageMenu').hidden = !open; $('manageBtn').setAttribute('aria-expanded', String(open)); };
document.addEventListener('click', e => { if (!e.target.closest('#manageWrap')) { $('manageMenu').hidden = true; $('manageBtn').setAttribute('aria-expanded', 'false'); } });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { $('manageMenu').hidden = true; $('manageBtn').setAttribute('aria-expanded', 'false'); document.querySelectorAll('.msg-more .menu-pop').forEach(p => { p.hidden = true; }); } });
