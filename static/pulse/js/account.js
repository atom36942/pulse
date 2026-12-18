// Account blocked; load it before sync.js:
// <script src="/static/<app>/js/account.js"></script>.
// A blocked account is deactivated or deleted. AtomAccount.blocked({status, message, user}) recognises it: Atom's refusals (403 "account deactivated" or
// "account deleted" at login, token renewal and on every route) and a profile with deactivated_at or deleted_at.
// AtomAccount.BLOCKED_MESSAGE then names the reason ("Your account is deactivated. Please contact your admin." or "… was deleted. …").
// The page then signs out and calls AtomAccount.showBlocked(): the "Account deactivated" or "Account deleted" dialog, open over the login page until OK (a sign-out that closes
// every dialog reopens it). AtomAccount.blockedOpen() is true until OK, so the page shows no "Session expired" on top.
// The dialog uses the page's own modal header (dialog.modal > .modal-header; the page styles dialog.modal), like every other dialog.

(function () {
  // each refusal → its reason; "user not active" and "user is deleted" are what Atom before 8.2.0 sent on a route
  const REFUSALS = { "account deactivated": "deactivated", "account deleted": "deleted", "user not active": "deactivated", "user is deleted": "deleted" };
  const REASONS = {
    deactivated: { title: "Account deactivated", message: "Your account is deactivated. Please contact your admin." },
    deleted: { title: "Account deleted", message: "Your account was deleted. Please contact your admin." },
    blocked: { title: "Account blocked", message: "Your account is blocked. Please contact your admin." }
  };
  let reason = "blocked"; // the last refusal seen: BLOCKED_MESSAGE and the dialog say it
  const STYLE = `
dialog.atom-account{position:fixed!important;inset:0!important;margin:auto!important;transform:none!important;width:min(400px,calc(100vw - 32px))!important;height:fit-content!important;padding:0!important;border:0!important;border-radius:var(--radius-lg,12px);background:var(--surface,#fff);color:var(--ink,#1c2430);box-shadow:0 12px 40px rgb(0 0 0/.25);font-size:14px;line-height:1.45;font-family:inherit;text-align:left;z-index:2147483647}
dialog.atom-account::backdrop{background:var(--backdrop,rgb(0 0 0/.4))}
dialog.atom-account *{box-sizing:border-box;font-family:inherit}
.atom-account .atom-account-body{padding:var(--dialog-pad,18px 20px);display:grid;gap:14px}
.atom-account .atom-account-body p{margin:0;padding:0}`;

  // a blocked account: Atom refused it (403 with one of its refusals) or the profile is deactivated or deleted
  function blocked({ status, message, user } = {}) {
    const refused = status === 403 ? REFUSALS[String(message || "").toLowerCase()] : user ? (user.deleted_at ? "deleted" : user.deactivated_at ? "deactivated" : "") : "";
    if (refused) reason = refused;
    return !!refused;
  }

  let dialog,
    acknowledged = true;
  function showBlocked() {
    if (!dialog) {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.appendChild(style);
      dialog = document.createElement("dialog");
      dialog.className = "atom-account modal";
      dialog.setAttribute("aria-labelledby", "atom-account-title");
      dialog.innerHTML = `<div class="modal-header"><div><h2 id="atom-account-title"></h2></div><button type="button" class="modal-close" data-action="ok" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div>
<div class="atom-account-body"><p></p></div>`;
      document.body.appendChild(dialog);
      dialog.addEventListener("cancel", event => event.preventDefault()); // Escape does nothing: only the × closes it
      dialog.addEventListener("close", () => {
        if (!acknowledged) setTimeout(() => !acknowledged && !dialog.open && dialog.showModal(), 0); // closed by a sign-out: back on top
      });
      dialog.querySelector('[data-action="ok"]').onclick = () => {
        acknowledged = true;
        dialog.close();
      };
    }
    dialog.querySelector("h2").textContent = REASONS[reason].title;
    dialog.querySelector(".atom-account-body p").textContent = REASONS[reason].message;
    acknowledged = false;
    if (!dialog.open) dialog.showModal();
  }

  const blockedOpen = () => !acknowledged;

  window.AtomAccount = {
    blocked,
    showBlocked,
    blockedOpen,
    get BLOCKED_MESSAGE() {
      return REASONS[reason].message;
    }
  };
})();
