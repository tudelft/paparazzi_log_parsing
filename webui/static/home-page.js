// The Home page itself: loads the account and /api/home, greets the user and draws the cards. Last of the home-*.js
// files. From the other files: what they draw. From the theme: Times.
(() => {
  const state = HomeState;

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
    HomeWeather.paint();
    HomeLists.paintAircraft();
    HomeLists.paintProjects();
    HomeCards.layout();
  }

  // Each with its own requests; the page does not wait for them
  function paintLater() {
    HomeAttention.paint().catch(state.showError);
    HomeLists.paintQualifications();
    HomeLists.paintTraining();
    HomeLists.paintDocuments();
  }

  async function load() {
    try {
      state.data = await state.homeAnswer;
    } catch (error) {
      state.showError(error);
      return;
    }
    paintGreeting();
    HomeWeather.readPlace();
    paintCards();
    paintLater();
  }

  function useAccount(account) {
    const {user} = account;
    state.me = user;
    state.flags = account;
    $('who').textContent = user.display_name + (user.is_admin ? ' (admin)' : '');
    $('manageWrap').hidden = !user.is_admin;
  }

  async function start() {
    try {
      const response = await fetch('/api/me');
      useAccount(await response.json());
    } catch (error) {
      state.showError(error);
      return;
    }
    load();
  }

  window.addEventListener('popstate', () => {
    if (!state.data) return;
    HomeWeather.readPlace();
    HomeWeather.paint();
  });

  start();
})();
