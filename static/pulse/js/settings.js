// Settings.
// Load it in <head>, before the page draws: <script src="/static/<app>/js/settings.js"></script>; it applies the saved choices at once, so the page never flashes another look.
// AtomSettings.open() (the account menu's Settings) shows the Settings dialog: one row per setting (SETTINGS below), each a choice of a few options:
// - Theme: Light (the default), Dark, or System (follows the computer's light or dark mode, and changes with it)
// - Density: Comfortable (the default) or Compact (smaller rows, fields and buttons, for more on screen)
// A choice applies at once and is saved in this browser, in the page's own localStorage key (<html data-storage-key="<app>">, the key the app keeps its login in) under "settings": {theme, density};
// so each app (and each Atom page) keeps its own; logout removes the whole key, so the page is back on its defaults; every tab of the page follows a change.
// The result is <html data-theme="light|dark" data-density="comfortable|compact">; the theme section of css/<app>.css has the colours and sizes for each.
// The dialog uses the page's own modal header (dialog.modal > .modal-header with a .modal-close button), like every other dialog.
(function () {
  const ICONS = {
    system: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    dark: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
    comfortable: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    compact: '<path d="M4 5h16M4 9h16M4 13h16M4 17h16"/>'
  };
  const SETTINGS = [
    { key: "theme", label: "Theme", fallback: "light", options: [["light", "Light"], ["dark", "Dark"], ["system", "System"]] },
    { key: "density", label: "Density", fallback: "comfortable", options: [["comfortable", "Comfortable"], ["compact", "Compact"]] }
  ];
  const STYLE = `
dialog.atom-settings{position:fixed!important;inset:0!important;margin:auto!important;transform:none!important;width:min(440px,calc(100vw - 32px))!important;height:fit-content!important;max-height:calc(100vh - 32px);overflow:auto;padding:0!important;border:0!important;border-radius:var(--radius-lg,12px);background:var(--surface,#fff);color:var(--ink,#1c2430);box-shadow:0 12px 40px rgb(0 0 0/.25);font-size:14px;line-height:1.5}
dialog.atom-settings::backdrop{background:var(--backdrop,rgb(0 0 0/.4))}
dialog.atom-settings *{box-sizing:border-box;font-family:inherit;letter-spacing:normal;text-transform:none}
.atom-settings .atom-settings-body{padding:var(--dialog-pad,18px 20px);display:grid;gap:12px}
.atom-settings .atom-settings-row{display:grid;gap:10px;padding:14px;border:1px solid var(--line,#e3e7ed);border-radius:var(--radius-lg,12px)}
.atom-settings .atom-settings-row strong{display:block;font-size:var(--fs,13px);font-weight:600}
.atom-settings .atom-settings-choices{display:grid;grid-auto-columns:1fr;grid-auto-flow:column;gap:4px;padding:4px;border-radius:calc(var(--radius,6px) + 4px);background:var(--surface-2,#f2f4f7)}
.atom-settings .atom-settings-choices button{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;margin:0;height:32px;padding:0 10px;border:1px solid transparent;border-radius:var(--radius,6px);background:transparent;color:var(--muted,#5f6b7a);font-size:var(--fs,13px);font-weight:600;cursor:pointer;box-shadow:none}
.atom-settings .atom-settings-choices button:hover{color:var(--ink,#1c2430)}
.atom-settings .atom-settings-choices button[aria-checked="true"]{background:var(--surface,#fff);border-color:var(--line-strong,#cfd5de);color:var(--brand-ink,#1a396f);box-shadow:var(--shadow,0 1px 2px rgb(0 0 0/.06))}
.atom-settings .atom-settings-choices button:focus-visible{outline:none;box-shadow:var(--ring,0 0 0 3px rgb(34 100 79/.22))}
.atom-settings .atom-settings-choices svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}`;
  const KEY = document.documentElement.dataset.storageKey;
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  let dialog = null;

  // the page's stored object (an object, or {} when missing or unreadable)
  function stored() {
    try {
      const data = JSON.parse(localStorage.getItem(KEY) || "{}");
      return data && typeof data === "object" && !Array.isArray(data) ? data : {};
    } catch {
      return {};
    }
  }
  // the saved option of a setting, or its default
  function value(setting) {
    const saved = stored().settings?.[setting.key];
    return setting.options.some(([option]) => option === saved) ? saved : setting.fallback;
  }
  function apply() {
    const [theme, density] = SETTINGS.map(value);
    document.documentElement.dataset.theme = theme === "system" ? (media.matches ? "dark" : "light") : theme;
    document.documentElement.dataset.density = density;
    if (dialog) for (const button of dialog.querySelectorAll("[data-option]")) button.setAttribute("aria-checked", String(value(SETTINGS[button.dataset.setting]) === button.dataset.option));
  }
  function choose(setting, option) {
    const data = stored();
    try {
      localStorage.setItem(KEY, JSON.stringify({ ...data, settings: { ...data.settings, [setting.key]: option } }));
    } catch {}
    apply();
  }

  function build() {
    const style = document.createElement("style");
    style.textContent = STYLE;
    document.head.appendChild(style);
    const node = document.createElement("dialog");
    node.className = "atom-settings modal";
    node.setAttribute("aria-labelledby", "atom-settings-title");
    const rows = SETTINGS.map(
      (setting, index) => `<div class="atom-settings-row"><div><strong id="atom-settings-${setting.key}">${setting.label}</strong></div>
    <div class="atom-settings-choices" role="radiogroup" aria-labelledby="atom-settings-${setting.key}">${setting.options.map(([option, label]) => `<button type="button" role="radio" data-setting="${index}" data-option="${option}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[option]}</svg>${label}</button>`).join("")}</div></div>`
    );
    node.innerHTML = `<div class="modal-header"><div><h2 id="atom-settings-title">Settings</h2></div><button type="button" class="modal-close" data-action="close" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div>
<div class="atom-settings-body">${rows.join("")}</div>`;
    document.body.appendChild(node);
    for (const button of node.querySelectorAll('[data-action="close"]')) button.addEventListener("click", () => node.close());
    node.addEventListener("click", event => {
      const button = event.target.closest("[data-option]");
      if (button) choose(SETTINGS[button.dataset.setting], button.dataset.option);
    });
    // arrow keys move the choice, as in any radio group
    node.addEventListener("keydown", event => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      const button = event.target.closest?.("[data-option]");
      if (!step || !button) return;
      event.preventDefault();
      const setting = SETTINGS[button.dataset.setting],
        options = setting.options.map(([option]) => option);
      const next = options[(options.indexOf(value(setting)) + step + options.length) % options.length];
      choose(setting, next);
      node.querySelector(`[data-setting="${button.dataset.setting}"][data-option="${next}"]`).focus();
    });
    return node;
  }

  function open() {
    if (!dialog) dialog = build();
    apply();
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('[aria-checked="true"]')?.focus();
  }

  apply();
  media.addEventListener("change", apply); // System follows the computer as it changes
  window.addEventListener("storage", event => {
    if (event.key === null || event.key === KEY) apply();
  }); // another tab changed a setting, or logged out

  window.AtomSettings = { open, apply }; // apply(): the page calls it after logout removed its key, so it is back on the defaults at once
})();
