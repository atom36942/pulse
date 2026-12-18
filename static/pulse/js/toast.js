// Notification (toast); its look is the "toast" section of css/pulse.css.
// Load with <script src="/static/<app>/js/toast.js"></script>; it builds its own element, so the page needs no markup.
// AtomToast.show(message, {error, onOpen}): bottom right (centred on a phone), one at a time, the newest replacing the last.
// - a green check, or a red ! when error is true; the message, with a task or record number such as #42 in green (built from text, never HTML)
// - onOpen adds an open icon that runs it (e.g. opens the new record); × closes; it stays 6 s (8 s with an open icon) and while the mouse is over it
// - shown in the top layer (popover), so it is visible above an open dialog too
// AtomToast.close() hides it.
(() => {
  const SHOW_MS = 6000,
    OPEN_MS = 8000,
    ICON = {
      ok: '<svg class="toast-icon-ok" viewBox="0 0 24 24"><path d="m6 12.5 4 4 8-9" /></svg>',
      error: '<svg class="toast-icon-error" viewBox="0 0 24 24"><path d="M12 7v6M12 17h.01" /></svg>',
      open: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>',
      close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>'
    };
  let box = null,
    timer = null,
    ms = SHOW_MS,
    onOpen = null;

  function build() {
    box = document.createElement("div");
    box.className = "toast";
    box.setAttribute("role", "status");
    box.setAttribute("aria-live", "polite");
    box.popover = "manual";
    box.innerHTML = `<span class="toast-icon" aria-hidden="true">${ICON.ok}${ICON.error}</span><span class="toast-text"></span><span class="toast-divider" aria-hidden="true"></span><button class="toast-btn toast-open" type="button" aria-label="Open" title="Open">${ICON.open}</button><button class="toast-btn toast-close" type="button" aria-label="Close" title="Close">${ICON.close}</button>`;
    document.body.append(box);
    box.querySelector(".toast-close").addEventListener("click", close);
    box.querySelector(".toast-open").addEventListener("click", () => {
      const open = onOpen;
      close();
      Promise.resolve(open?.()).catch(error => show(error.message, { error: true }));
    });
    box.addEventListener("mouseenter", () => clearTimeout(timer));
    box.addEventListener("mouseleave", () => box.matches(":popover-open") && restart());
  }
  function restart() {
    clearTimeout(timer);
    timer = setTimeout(close, ms);
  }
  function show(message, { error = false, onOpen: open = null } = {}) {
    if (!box) build();
    box.querySelector(".toast-text").replaceChildren(
      ...String(message)
        .split(/(#\d+)/)
        .map(part => {
          if (!/^#\d+$/.test(part)) return document.createTextNode(part);
          const id = document.createElement("span");
          id.className = "toast-id";
          id.textContent = part;
          return id;
        })
    );
    onOpen = open;
    ms = open ? OPEN_MS : SHOW_MS;
    box.classList.toggle("error", !!error);
    box.classList.toggle("has-open", !!open);
    // shown again so it is the newest thing in the top layer, above a dialog opened since
    if (box.matches(":popover-open")) box.hidePopover();
    box.showPopover();
    restart();
  }
  function close() {
    clearTimeout(timer);
    onOpen = null;
    if (box?.matches(":popover-open")) box.hidePopover();
  }
  window.AtomToast = { show, close };
})();
