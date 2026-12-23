// /api/home is asked for at once, next to /api/me (not after it)
const homeData = api('/api/home');
homeData.catch(() => {});
async function load() {
  try {
    data = await homeData;
  } catch (e) { $('err').textContent = e.message; return; }
  const hour = new Date().getHours();
  $('hello').textContent = `${hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'}, ${data.user.display_name.split(' ')[0]}`;
  const sub = Times.format(new Date(), {weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'});
  $('helloSub').textContent = sub;
  $('helloSub').title = sub;
  const wanted = +new URLSearchParams(location.search).get('place');
  place = data.places.some(p => p.id === wanted) ? wanted : data.place_id;
  paintMessages();
  paintFlying();
  paintModuleCards();
  paintRecent();
  paintMedia();
  paintToday();
  paintWeather();
  paintAircraft();
  paintProjects();
  layout();
  paintTodo().catch(e => { $('err').textContent = e.message; });
  paintQualifications();
  paintTraining();
  paintDocuments();
}
window.addEventListener('popstate', () => {
  if (!data) return;
  const wanted = +new URLSearchParams(location.search).get('place');
  place = data.places.some(p => p.id === wanted) ? wanted : data.place_id;
  paintWeather();
});
fetch('/api/me').then(r => r.json()).then(d => {
  me = d.user;
  flags = d;
  $('who').textContent = d.user.display_name + (d.user.is_admin ? ' (admin)' : '');
  $('manageWrap').hidden = !d.user.is_admin;  // admins: the welcome message and notices of this page
  load();
}).catch(e => { $('err').textContent = e.message; });
