// Runs early (blocking, in <head>) so the saved theme is applied before first paint.
// The design is paper-light by default; dark is used only if the visitor chose it.
(function () {
  try {
    if (localStorage.getItem('theme') === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
    }
  } catch (e) { /* storage blocked: stay on the light theme */ }
})();
