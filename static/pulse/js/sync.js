// Sync dialog, the same file in every app: shows what this browser keeps for the page and refreshes it.
// Load with <script src="/static/<app>/js/sync.js"></script>, then call AtomSync.open({...}) from the account menu's Sync;
// AtomSync.run({...}) runs the same sync without the dialog (the page's auto sync).
// localStorage[key] = {token: {access_token, refresh_token}, user, synced_at, ...small values}; the synced data lives in IndexedDB database <key>.
// The dialog uses the standard dialog layout: the page's modal header, the body, then the actions bar (--bg, a --line on top), like every other dialog; the status line shows only when it has text.
// The dialog uses the page's own modal header (dialog.modal > .modal-header with a .modal-close button; the page styles dialog.modal) and the page's row list (.kv-list, the account CSS), so it looks like My profile.
// Header: "Last synced 5 min ago"; rows: Local storage and IndexedDB, each "Used, <n> items" or "Not used".
// Sync now: renews the token, reloads the user from /my/profile, saves the app settings from /info (labels and export limit), then runs the page's refresh(), which downloads its data again into IndexedDB.
// AtomSync.info(key) returns the saved settings: {label, export_limit}, {} before the first Sync; the page never hardcodes labels.
// AtomSync.loadInfo(key) runs only the /info step (a page's own first load uses it before drawing labels).
// AtomSync.due(options) says whether it is time to sync (the page's auto sync checks it every minute and on tab focus).
// A blocked account (account.js, loaded before this file, recognises it): Sync stops with an error that has expired and blocked set, and the page's
// onLoginExpired(error) gets it.
// While it runs the page is locked (the dialog is modal and cannot be closed) and a bar shows the step; after TIMEOUT_MS it gives up, so a hung network never leaves the page locked.

(function () {
  const TIMEOUT_MS = 60000;
  const STEPS = ["Renewing login…", "Loading your profile…", "Loading settings…", "Downloading data…"];
  const STYLE = `
dialog.atom-sync{position:fixed!important;inset:0!important;margin:auto!important;transform:none!important;width:min(400px,calc(100vw - 32px))!important;height:fit-content!important;max-height:calc(100vh - 32px);overflow:auto;padding:0!important;border:0!important;border-radius:var(--radius-lg,12px);background:var(--surface,#fff);color:var(--ink,#1c2430);box-shadow:0 12px 40px rgb(0 0 0/.25);font-size:14px;line-height:1.45;font-family:inherit;text-align:left;letter-spacing:normal;text-transform:none;z-index:2147483647}
dialog.atom-sync::backdrop{background:var(--backdrop,rgb(0 0 0/.4))}
dialog.atom-sync *{box-sizing:border-box;font-family:inherit;letter-spacing:normal;text-transform:none}
.atom-sync .atom-sync-body{padding:var(--dialog-pad,18px 20px);display:grid;gap:14px}
.atom-sync .atom-sync-status{margin:0;padding:0;color:var(--muted,#667085)}
.atom-sync .atom-sync-status:empty{display:none}
.atom-sync .atom-sync-status.error{color:var(--danger,#b42318)}
.atom-sync .atom-sync-actions{display:flex;justify-content:flex-end;gap:8px;margin:0;padding:var(--dialog-actions-pad,12px 20px);border-top:1px solid var(--line,#e3e7ed);background:var(--bg,#f6f8fb)}
.atom-sync .atom-sync-actions button{appearance:none;margin:0;width:auto;min-width:0;height:var(--btn-h,36px);line-height:1.2;font-size:var(--fs,13px);font-weight:600;border-radius:var(--radius,6px);padding:var(--btn-pad,0 14px);cursor:pointer;border:1px solid var(--line-strong,#d0d5dd);background:var(--surface,#fff);color:var(--ink,#1c2430);box-shadow:none}
.atom-sync .atom-sync-actions button.primary{background:var(--brand,#1f6feb);border-color:var(--brand,#1f6feb);color:#fff}
.atom-sync button:disabled{opacity:.6;cursor:default}
.atom-sync .atom-sync-progress{height:6px;margin:0;border-radius:3px;background:var(--line,#eaecf0);overflow:hidden}
.atom-sync .atom-sync-progress[hidden]{display:none}
.atom-sync .atom-sync-bar{height:100%;width:0;background:var(--brand,#1f6feb);border-radius:3px;transition:width .3s ease}`;

  function stored(key) {
    try {
      return JSON.parse(localStorage.getItem(key) || "{}") || {};
    } catch (_) {
      return {};
    }
  }

  function save(key, changes) {
    try {
      localStorage.setItem(key, JSON.stringify({ ...stored(key), ...changes }));
    } catch (_) {}
  }

  async function databaseItems(name) {
    // undefined when the database doesn't exist (opening it would create an empty one)
    if (indexedDB.databases && !(await indexedDB.databases()).some(db => db.name === name)) return undefined;
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open(name);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      const stores = [...db.objectStoreNames];
      if (!stores.length) return 0;
      const tx = db.transaction(stores, "readonly");
      const counts = await Promise.all(
        stores.map(
          s =>
            new Promise(resolve => {
              const r = tx.objectStore(s).count();
              r.onsuccess = () => resolve(r.result);
              r.onerror = () => resolve(0);
            })
        )
      );
      return counts.reduce((a, b) => a + b, 0);
    } finally {
      db.close();
    }
  }

  // "just now", "5 min ago", "3 hr ago", "2 days ago", ... from a millisecond timestamp
  function ago(ms) {
    const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (seconds < 60) return "just now";
    for (const [size, unit] of [[31536000, "yr"], [2592000, "mo"], [86400, "day"], [3600, "hr"], [60, "min"]]) {
      if (seconds >= size) {
        const count = Math.floor(seconds / size);
        return `${count} ${unit === "day" && count !== 1 ? "days" : unit} ago`; // the same words as the task list
      }
    }
  }

  const items = count => `${count} item${count === 1 ? "" : "s"}`;

  // a .kv-list row: icon and label, then the value (filled by show())
  const ICONS = {
    local: '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M5 13 7.5 5h9L19 13"/><path d="M7 16.5h.01"/>',
    idb: '<ellipse cx="12" cy="5.5" rx="7" ry="2.5"/><path d="M5 5.5v13c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-13"/><path d="M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5"/>'
  };
  const row = (field, label) => `<div class="kv-row"><span class="kv-label"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[field]}</svg>${label}</span><span class="kv-value" data-field="${field}">…</span></div>`;

  async function summary(options) {
    const local = stored(options.key);
    let localCount = Object.keys(local).length; // the values in localStorage[key], plus any "<key>.<name>" entries beside it
    try {
      localCount += Object.keys(localStorage).filter(name => name.startsWith(`${options.key}.`)).length;
    } catch (_) {}
    let idb = "Not used";
    if ((options.databases || []).length) {
      const counts = await Promise.all(options.databases.map(name => databaseItems(name).catch(() => undefined)));
      const found = counts.filter(n => n !== undefined);
      const total = found.reduce((a, b) => a + b, 0);
      idb = total ? `Used, ${items(total)}` : "Not used";
    }
    return {
      local: localCount ? `Used, ${items(localCount)}` : "Not used",
      idb,
      synced: local.synced_at ? `Last synced ${ago(local.synced_at)}` : "Never synced"
    };
  }

  const { blocked } = window.AtomAccount;
  const blockedError = () => Object.assign(new Error(window.AtomAccount.BLOCKED_MESSAGE), { expired: true, blocked: true, status: 403 });

  async function call(url, token, method, signal) {
    const res = await fetch(url, { method, headers: { Authorization: `Bearer ${token}` }, signal });
    const data = await res.json().catch(() => ({}));
    if (blocked({ status: res.status, message: data.message })) throw blockedError();
    if ([401, 403].includes(res.status))
      throw Object.assign(new Error("Your login has expired. Please log in again."), { expired: true });
    if (!res.ok || data.status !== 1) throw new Error("Sync failed. Please try again.");
    return data.message;
  }

  // step(i) reports progress; signal stops the requests when the time limit passes
  async function syncNow(options, step, signal) {
    const token = stored(options.key).token || {};
    if (!token.refresh_token)
      throw Object.assign(new Error("Your login has expired. Please log in again."), { expired: true });
    step(0);
    const fresh = await call("/token-refresh", token.refresh_token, "POST", signal);
    save(options.key, { token: fresh });
    step(1);
    const user = await call("/my/profile", fresh.access_token, "GET", signal);
    if (blocked({ user })) throw blockedError();
    save(options.key, { user });
    step(2);
    await loadInfo(options.key, signal);
    step(3);
    if (options.refresh) await options.refresh();
    if (signal.aborted) throw new Error("Sync took too long."); // the page's refresh finished after the time limit: not marked as synced
    save(options.key, { synced_at: Date.now() });
  }

  // the whole sync, or a rejection after TIMEOUT_MS (the requests in flight are aborted)
  function syncWithin(options, step) {
    const controller = new AbortController();
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Sync took too long."));
      }, TIMEOUT_MS);
    });
    return Promise.race([syncNow(options, step, controller.signal), limit]).finally(() => clearTimeout(timer));
  }

  function build() {
    if (!document.getElementById("atom-sync-style")) {
      const style = document.createElement("style");
      style.id = "atom-sync-style";
      style.textContent = STYLE;
      document.head.appendChild(style);
    }
    const dialog = document.createElement("dialog");
    dialog.className = "atom-sync modal";
    dialog.setAttribute("aria-labelledby", "atom-sync-title");
    dialog.innerHTML = `<div class="modal-header"><div><h2 id="atom-sync-title">Sync</h2><p data-field="synced">…</p></div><button type="button" class="modal-close" data-action="close" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div>
<div class="atom-sync-body">
  <div class="kv-list">${row("local", "Local storage")}${row("idb", "IndexedDB")}</div>
  <div class="atom-sync-progress" hidden><div class="atom-sync-bar"></div></div>
  <p class="atom-sync-status" role="status"></p>
</div>
<div class="atom-sync-actions"><button type="button" class="primary" data-action="sync">Sync now</button></div>`;
    document.body.appendChild(dialog);
    return dialog;
  }

  let dialog,
    busy = false;
  function lock(on) {
    busy = on;
    for (const button of dialog.querySelectorAll("button")) button.disabled = on;
    dialog.querySelector(".atom-sync-progress").hidden = !on;
  }

  async function open(options) {
    if (!dialog) {
      dialog = build();
      dialog.addEventListener("cancel", event => {
        if (busy) event.preventDefault();
      }); // Escape does nothing while syncing
      dialog.addEventListener("close", () => {
        if (busy) dialog.showModal();
      }); // a browser that closes it anyway (Escape pressed twice) gets it back
    }
    const status = dialog.querySelector(".atom-sync-status");
    const syncButton = dialog.querySelector('[data-action="sync"]');
    const bar = dialog.querySelector(".atom-sync-bar");
    const step = i => {
      status.textContent = `${STEPS[i]} (${i + 1} of ${STEPS.length})`;
      bar.style.width = `${Math.round((i / STEPS.length) * 100)}%`;
    }; // the bar shows finished steps
    const show = async () => {
      const s = await summary(options);
      for (const field of ["local", "idb", "synced"])
        dialog.querySelector(`[data-field="${field}"]`).textContent = s[field];
    };
    status.textContent = "";
    status.classList.remove("error");
    lock(false);
    for (const button of dialog.querySelectorAll('[data-action="close"]')) button.onclick = () => dialog.close();
    syncButton.onclick = async () => {
      status.classList.remove("error");
      bar.style.width = "0";
      lock(true);
      let expired = false,
        err;
      try {
        await syncWithin(options, step);
        bar.style.width = "100%";
        status.textContent = "Everything is up to date.";
      } catch (error) {
        err = error;
        expired = !!err.expired;
        status.classList.add("error");
        status.textContent = expired ? err.message : "Sync failed. Please try again.";
        if (!expired) console.error("Sync failed:", err);
      } finally {
        lock(false);
        await show().catch(() => {});
      }
      if (expired && options.onLoginExpired) {
        dialog.close();
        options.onLoginExpired(err);
      }
    };
    if (!dialog.open) dialog.showModal();
    await show().catch(() => {});
  }

  // the same sync as "Sync now", without the dialog; rejects with err.expired when the login has run out
  function run(options) {
    return syncWithin(options, () => {});
  }

  // GET /info (public) → localStorage[key].info = {label, permission, export_limit}: the labels and settings the page shows (label.<table>.<column> = {"1": "To Do", ...}; permission = {"30": "PUT /admin/object-update/{table}", ...})
  // ELECTRON GAP: /info answers {version, signup_role, label} and no export_limit (the most rows an export holds, 1,000,000 in Electron), so it is saved as 0 and the Export dialog shows no maximum
  async function loadInfo(key, signal) {
    const res = await fetch("/info", { signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.status !== 1) throw new Error("Sync failed. Please try again.");
    save(key, { info: { label: data.message.label || {}, permission: data.message.permission || {}, export_limit: Number(data.message.export_limit) || 0 } });
  }

  function info(key) {
    return stored(key).info || {};
  }

  // time to sync: never synced, synced_at older than options.autoRefreshMs, or no saved info (a browser synced before /info joined Sync)
  function due(options) {
    const local = stored(options.key),
      syncedAt = Number(local.synced_at) || 0;
    return !syncedAt || !local.info || Date.now() - syncedAt >= options.autoRefreshMs;
  }

  window.AtomSync = { open, run, info, loadInfo, due };
})();
