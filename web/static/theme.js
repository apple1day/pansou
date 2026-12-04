(() => {
  "use strict";

  const STORAGE_KEY = "pansou.web.theme";
  const root = document.documentElement;
  const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
  const normalize = (value) => value === "light" || value === "dark" ? value : "system";
  let preference = "system";
  let control;

  try { preference = normalize(localStorage.getItem(STORAGE_KEY)); } catch (_) { /* Use the system theme if storage is unavailable. */ }

  function applyTheme() {
    const theme = preference === "system" ? (systemTheme.matches ? "dark" : "light") : preference;
    root.dataset.theme = theme;
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) themeColor.content = theme === "dark" ? "#101715" : "#f6f7f1";
    if (control) control.value = preference;
  }

  // This script runs before the stylesheet so a saved dark theme is applied
  // before the first paint, independently of the search API or its script.
  applyTheme();
  systemTheme.addEventListener("change", () => {
    if (preference === "system") applyTheme();
  });
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    try {
      if (event.storageArea !== localStorage) return;
      preference = normalize(localStorage.getItem(STORAGE_KEY));
    } catch (_) { return; }
    applyTheme();
  });

  document.addEventListener("DOMContentLoaded", () => {
    control = document.getElementById("theme-select");
    if (!control) return;
    control.value = preference;
    control.addEventListener("change", () => {
      preference = normalize(control.value);
      applyTheme();
      try {
        if (preference === "system") localStorage.removeItem(STORAGE_KEY);
        else localStorage.setItem(STORAGE_KEY, preference);
      } catch (_) { /* Switching still works for this page when storage is blocked. */ }
    });
  }, { once: true });
})();
