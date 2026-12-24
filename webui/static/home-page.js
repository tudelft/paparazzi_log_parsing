// The Home page itself: loads the account and /api/home, greets the user and draws the cards. Last of the home-*.js
// files. From the other files: what they draw. From the theme: api, Times.
(() => {
  const state = HomeState;
  const MAX_WAIT_MS = 1500;  // the page is shown at the latest this long after /api/home; what is later comes in then

  function partOfDay() {
    const hour = new Date().getHours();
    if (hour < 12) return 'morning';
    return hour < 18 ? 'afternoon' : 'evening';
  }

  function paintGreeting() {
    const firstName = state.data.user.display_name.split(' ')[0];
    const today = Times.format(new Date(), {weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'});
    $('hello').textContent = `Good ${partOfDay()}, ${firstName}`;
    $('helloSub').textContent = today;
    $('helloSub').title = today;
  }

  // With what /api/home gave
  function paintCards() {
    HomeMessages.paint();
    HomeFlying.paint();
    HomeCards.paintModuleCards();
    HomeRecent.paint();
    HomeMedia.paint();
    HomeWeather.paintToday();
    HomeLists.paintAircraft();
    HomeLists.paintProjects();
    HomeCards.layout();
  }

  // Each with its own requests, all at the same time
  function paintAsked() {
    const attention = HomeAttention.paint().catch(error => {
      state.showError('attention', `Could not load all that needs your attention: ${error.message}`);
    });
    return Promise.allSettled([
      attention,
      HomeWeather.paint(),
      HomeLists.paintQualifications(),
      HomeLists.paintTraining(),
      HomeLists.paintDocuments(),
    ]);
  }

  // The cards are shown in one go, in their final place
  function showContent() {
    document.querySelector('main').classList.remove('loading');
  }

  function useUser(user) {
    state.me = user;
    $('who').textContent = user.display_name + (user.is_admin ? ' (admin)' : '');
    $('manageWrap').hidden = !user.is_admin;
  }

  function showLoadFailed(error) {
    state.showError('home', `Could not load your Home page (reload to try again): ${error.message}`);
    for (const loading of document.querySelectorAll('.grid .empty')) loading.textContent = 'Could not be loaded.';
  }

  async function load() {
    try {
      state.data = await state.homeAnswer;
    } catch (error) {
      showLoadFailed(error);
      return;
    }
    if (!state.me) useUser(state.data.user);  // /api/me failed
    $('customizeBtn').disabled = false;  // only now is the user's own choice known
    paintGreeting();
    HomeWeather.readPlace();
    const asked = paintAsked();
    paintCards();
    await Promise.race([asked, new Promise(done => { setTimeout(done, MAX_WAIT_MS); })]);
  }

  // Without the account the cards are still shown, without what needs its switches (trainings, documents)
  async function start() {
    try {
      state.flags = await api('/api/me');
      useUser(state.flags.user);
    } catch (error) {
      state.showError('account', `Could not load your account (reload the page): ${error.message}`);
    }
    await load();
  }

  state.optionReverted = () => {
    HomeFlying.paint();
    HomeCards.paintModuleCards();
  };

  window.addEventListener('popstate', () => {
    if (!state.data) return;
    HomeWeather.readPlace();
    HomeWeather.paint();
  });

  start().finally(showContent);
})();
