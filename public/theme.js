/* Pre-paint theme selection. Loaded as a blocking same-origin script so the
   first frame already uses the right palette (CSP: script-src 'self'). */
(function () {
  var KEY = 'lfg-theme';
  var COLORS = { light: '#f5eee2', dark: '#141714' };
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function stored() {
    try {
      var v = window.localStorage.getItem(KEY);
      return v === 'light' || v === 'dark' ? v : null;
    } catch (e) {
      return null;
    }
  }

  function apply(theme) {
    root.setAttribute('data-theme', theme);
    root.style.colorScheme = theme;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', COLORS[theme]);
  }

  apply(stored() || (media && media.matches ? 'dark' : 'light'));

  // Follow the system setting until the user picks a theme explicitly.
  if (media) {
    var onChange = function (e) {
      if (!stored()) apply(e.matches ? 'dark' : 'light');
    };
    if (media.addEventListener) media.addEventListener('change', onChange);
    else if (media.addListener) media.addListener(onChange);
  }
})();
