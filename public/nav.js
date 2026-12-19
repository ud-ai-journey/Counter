// Screen history for the installed (home-screen) app, which has no browser back button and no address bar.
// Every screen change adds a history entry, so the phone's own Back (Android button, iPhone edge-swipe) and the in-app Back
// button do the same thing: go to the screen the person came from. At the first screen, Back leaves the app as normal.
// It knows nothing about the page itself (everything it touches is passed in), so a test can run it against a pretend history.
(function (g) {
  function createNav({ history, location, tabs, rootOf, allowed = () => true, restorable = () => true, parentOf = () => null, onShow }) {
    let current = null;
    const stateOf = (tab, n) => ({ tab, n });
    const url = (tab) => location.pathname + location.search + '#' + tab;
    const depth = () => (history.state && history.state.n) || 0;
    const resolve = (tab) => (tabs.includes(tab) && allowed(tab) ? tab : rootOf());
    const render = (tab) => { current = tab; onShow(tab); return tab; };

    // Open a screen. A new entry is added, unless it is the screen already showing, or `replace` says to swap the current entry.
    function go(tab, { replace = false } = {}) {
      tab = resolve(tab);
      if (tab === current && !replace) return render(tab);
      const n = depth() + (replace ? 0 : 1);
      history[replace ? 'replaceState' : 'pushState'](stateOf(tab, n), '', url(tab));
      return render(tab);
    }
    // The browser moved through its history (Back or Forward).
    function pop(state) {
      const asked = state && state.tab;
      let tab = resolve(asked);
      if (tab === asked && !restorable(tab)) tab = parentOf(tab) || rootOf(); // e.g. a success screen after a reload: its details are gone
      if (tab !== asked) history.replaceState(stateOf(tab, (state && state.n) || 0), '', url(tab));
      return render(tab);
    }
    // The in-app Back button: exactly what the phone's Back does. With no earlier screen of ours, go to the parent screen instead.
    function back() {
      if (depth() > 0) history.back();
      else go(parentOf(current) || rootOf(), { replace: true });
    }
    // First screen after the app opens or reloads. A reload keeps the screen the person was on; a typed #address is opened on top of the first screen.
    function start(hashTab) {
      const root = rootOf(), st = history.state;
      if (st && st.tab && tabs.includes(st.tab) && allowed(st.tab)) return pop(st);
      history.replaceState(stateOf(root, 0), '', url(root));
      render(root);
      if (hashTab && hashTab !== root && tabs.includes(hashTab) && allowed(hashTab) && restorable(hashTab)) go(hashTab);
      return current;
    }
    return { go, pop, back, start, current: () => current };
  }
  g.TilloNav = { createNav };
})(typeof window !== 'undefined' ? window : globalThis);
