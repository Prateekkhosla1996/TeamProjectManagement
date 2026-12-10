// Applies the saved colour theme before the app draws, so a dark-mode page never flashes white.
// Kept as a file (not inline) because the site's Content-Security-Policy only allows scripts from itself.
// The choice is "light", "dark" or "system" (follow the device); see src/theme.ts.
(function () {
  try {
    var pref = localStorage.getItem("teampm.theme") || "system";
    var dark = pref === "dark" || (pref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  } catch (e) {
    document.documentElement.dataset.theme = "light";
  }
})();
