// Pulse: team task tracker (list, kanban, dashboard, calendar, comments, CSV export)
/* ==== settings ==== */
const TASK_STATUS = { TODO: 1, IN_PROGRESS: 2, BLOCKED: 3, REVIEW: 4, DONE: 5 };
const PULSE_ROLE = Number(document.getElementById("role").value), // the login role: only the hidden #role field in index.html sets it
  PAGE_SIZE = 25,
  KANBAN_PAGE_SIZE = 25,
  TASK_TITLE_MAX = 100,
  TASK_DESCRIPTION_MAX = 5000, // a task is a short summary; long updates go in comments (the board never reads the description, so this is for reading, not speed)
  TASK_TAG_MAX = 5,
  CACHE_TTL_MS = 3 * 3600000, // auto sync every 3 hours
  CREATED_HIGHLIGHT_MS = 4000,
  STORAGE_KEY = "pulse", // localStorage: token, user, synced_at and small choices
  PRIORITY_DEFAULT = 2, // Medium: the task column's default (config_extend.py)
  PRIORITY_HIGH = 3, // red wherever a priority shows, so urgent work stands out (on a Kanban card a red pill)
  AGE_OLD_DAYS = 21, // an open task this many days old or more shows its age in red
  STORAGE_VERSION = 5, // raised when the browser storage layout changes: older data is dropped (the login stays)
  TOKEN_KEY = "token",
  PROFILE_KEY = "user",
  SYNCED_AT_KEY = "synced_at", // sync.js writes it too
  SCREEN_MAX = 30, // live screens kept in memory (newest first)
  DB_NAME = "pulse",
  DB_VERSION = 2, // raised when a record changes shape: the upgrade deletes the old stores
  DB_STORE = "cache",
  OPTIONS_RECORD = "options";
function pulseLocalData() {
  const data = readStorage(localStorage, STORAGE_KEY);
  return data && typeof data === "object" && !Array.isArray(data) ? data : {};
}
function storedToken() {
  const token = storedJson(TOKEN_KEY);
  return token?.access_token ? token : null;
}
const state = {
  token: storedToken(),
  boardDeferred: false, // true while a shared task (?task_id=) is open and the board behind it isn't loaded yet
  profile: null,
  users: [],
  userById: new Map(),
  tasks: [],
  kanbanColumns: new Map(),
  kanbanRequestId: 0,
  comments: [],
  mapping: {},
  page: 1,
  cursors: [null], // the cursor (last id of the page before) of every page visited, so Previous goes back without OFFSET
  hasNext: false,
  view: "tasks",
  taskLayout: "kanban", // the list opens as Kanban; the table is one click away
  draggingTaskId: null,
  updatingStatusIds: new Set(),
  editing: null,
  editingComment: null,
  commentTask: null,
  taskTagsDraft: [],
  search: "",
  filters: {},
  calendarMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  calendarAssignee: "",
  exportController: null,
  confirmResolve: null,
  confirmBlocking: false,
  blockingErrorOpen: false,
  blockingErrors: [],
  blockingErrorTimer: null,
  taskRequestId: 0,
  commentRequestId: 0,
  dashboardRequestId: 0,
  calendarRequestId: 0
};
const $ = id => document.getElementById(id);    // never cached: dialogs and the task detail redraw their elements

// notifications: the shared js/toast.js (bottom right; error, and onOpen for an open icon)
function toast(message, error = false, onOpen = null) {
  window.AtomToast.show(message, { error, onOpen });
}
/* ==== dialogs ==== */
// every dialog is a <dialog class="modal"> opened with showModal(): Escape and × close it
function openDialog(id) {
  const dialog = $(id);
  if (!dialog.open) dialog.showModal();
}
function closeDialog(id) {
  const dialog = $(id);
  if (dialog.open) dialog.close();
}
function closeConfirm(result = false) {
  if (state.confirmBlocking && !result) return;
  closeDialog("confirmModal");
  state.confirmBlocking = false;
  $("confirmCancelBtn").classList.remove("hidden");
  $("confirmCloseBtn").classList.remove("hidden");
  if (state.confirmResolve) {
    const resolve = state.confirmResolve;
    state.confirmResolve = null;
    resolve(result);
  }
}
function renderConfirmTable(rows, headers = []) {
  const isApiErrors = headers[1] === "API";
  headers.forEach((header, index) => ($("confirmHead" + (index + 1)).textContent = header));
  $("confirmTableBody").innerHTML = rows
    .map(
      row =>
        `<tr>${row.map((value, index) => `<td>${isApiErrors && index === 1 ? `<button type="button" class="api-path-button" aria-expanded="false">${escapeHtml(value)}</button>` : escapeHtml(value)}</td>`).join("")}</tr>`
    )
    .join("");
  $("confirmTable").classList.toggle("api-error-table", isApiErrors);
  $("confirmModal").classList.toggle("api-error-modal", isApiErrors);
  $("confirmTable").classList.toggle("hidden", !rows.length);
}
function confirmAction(
  title,
  message,
  confirmLabel = "Confirm",
  danger = false,
  rows = [],
  subtitle = "",
  blocking = false,
  headers = []
) {
  if (state.confirmResolve) closeConfirm(true);
  state.confirmBlocking = blocking;
  $("confirmCancelBtn").classList.toggle("hidden", blocking);
  $("confirmCloseBtn").classList.toggle("hidden", blocking);
  $("confirmTitle").textContent = title;
  $("confirmSubtitle").textContent = subtitle;
  $("confirmSubtitle").classList.toggle("hidden", !subtitle);
  $("confirmMessage").textContent = message;
  $("confirmMessage").classList.toggle("hidden", !message);
  renderConfirmTable(rows, headers);
  $("confirmBody").classList.toggle("hidden", !message && !rows.length);
  $("confirmOkBtn").textContent = confirmLabel;
  $("confirmOkBtn").className = `btn${danger ? " danger" : ""}`;
  openDialog("confirmModal");
  $("confirmOkBtn").focus();
  return new Promise(resolve => {
    state.confirmResolve = resolve;
  });
}
function blockingErrorRows() {
  return state.blockingErrors.map((error, index) => [index + 1, error.path, error.message]);
}
function showBlockingError(path, message) {
  if (!state.blockingErrors.some(error => error.path === path && error.message === message))
    state.blockingErrors.push({ path, message });
  if (state.blockingErrorOpen) {
    renderConfirmTable(blockingErrorRows(), ["#", "API", "Response message"]);
    return;
  }
  if (state.blockingErrorTimer) return;
  state.blockingErrorTimer = setTimeout(() => {
    state.blockingErrorTimer = null;
    state.blockingErrorOpen = true;
    void confirmAction("API requests failed", "", "Close", false, blockingErrorRows(), "Request failed.", true, [
      "#",
      "API",
      "Response message"
    ]).finally(() => {
      state.blockingErrorOpen = false;
      state.blockingErrors = [];
    });
  }, 50);
}
function readStorage(storage, key) {
  try {
    return JSON.parse(storage.getItem(key) || "null");
  } catch {
    return null;
  }
}
/* ==== storage ==== */
// localStorage "pulse": token, user, synced_at and small choices (layout); one JSON object (null removes a key)
function writeStorage(key, value) {
  const data = pulseLocalData();
  if (value === null) delete data[key];
  else data[key] = value;
  data.v = STORAGE_VERSION;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {}
}
function storedJson(key) {
  return pulseLocalData()[key] ?? null;
}
// IndexedDB "pulse", store "cache" (keyPath name): everything Sync downloads, as {name, user_id, saved_at, data}; a disposable cache, so failures read as empty
let dbPromise = null;
function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      for (const name of [...request.result.objectStoreNames]) request.result.deleteObjectStore(name);
      request.result.createObjectStore(DB_STORE, { keyPath: "name" });
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close(); // another tab deletes or upgrades the database
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}
async function cacheGet(name) {
  try {
    const db = await openDb(),
      record = await new Promise(resolve => {
        const request = db.transaction(DB_STORE).objectStore(DB_STORE).get(name);
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => resolve(null);
      });
    return record && String(record.user_id) === String(storedUser()?.id) ? record.data : null;
  } catch {
    return null;
  }
}
async function cacheSet(name, data) {
  try {
    const db = await openDb();
    await new Promise(resolve => {
      const tx = db.transaction(DB_STORE, "readwrite");
      tx.objectStore(DB_STORE).put({ name, user_id: storedUser()?.id ?? null, saved_at: Date.now(), data });
      tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
    });
  } catch {}
}
// live screens (task pages, Kanban columns, dashboard, calendar months): memory only, newest SCREEN_MAX, cleared after any change
const screenMemory = new Map();
function screenGet(key) {
  return screenMemory.get(key) ?? null;
}
function screenSet(key, value) {
  screenMemory.delete(key);
  screenMemory.set(key, value);
  while (screenMemory.size > SCREEN_MAX) screenMemory.delete(screenMemory.keys().next().value);
}
function screensClear() {
  screenMemory.clear();
}
// everything this page keeps in the browser, for logout: the localStorage key, the IndexedDB database, memory
function storageClear() {
  screensClear();
  state.options = null;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {}
  window.AtomSettings?.apply(); // the settings went with the key: back on the defaults
  dbPromise?.then(db => db.close()).catch(() => {});
  dbPromise = null;
  try {
    indexedDB.deleteDatabase(DB_NAME);
  } catch {}
}
// an older storage layout: keep the login and the settings (js/settings.js), drop the rest (old localStorage lists "pulse.*", the sessionStorage screen cache)
(() => {
  const data = pulseLocalData();
  if (data.v === STORAGE_VERSION) return;
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ v: STORAGE_VERSION, token: data.token ?? undefined, user: data.user ?? undefined, settings: data.settings ?? undefined })
    );
    for (const key of Object.keys(localStorage)) if (key.startsWith("pulse.")) localStorage.removeItem(key);
    for (const key of Object.keys(sessionStorage)) if (key.startsWith("pulse")) sessionStorage.removeItem(key);
  } catch {}
})();
function setBusy(button, busy, label) {
  button.disabled = busy;
  if (label) button.textContent = busy ? "Working…" : label;
}
function errorMessage(data, status) {
  if (typeof data?.message === "string" && data.status !== 1) return data.message;
  return status === 401 || status === 403 ? "Your session is not authorized." : "Something went wrong.";
}
// keeps the login alive: under 5 minutes left on the access token (or forced) → new tokens from POST /token-refresh, written into the same token object (it stands for this login, so code that checks state.token!==token still means "logged out or in meanwhile"); false when the refresh token is missing, expired or refused (log in again); a network failure keeps the token
const EXPIRED_MESSAGE = "Session expired. Log in again.";
let refreshing = null;
async function keepAlive(force = false) {
  const now = Date.now() / 1000;
  if (!state.token?.access_token) return false;
  if (!force && Number(state.token.access_token_expires_at) - now > 300) return true;
  if (!state.token.refresh_token || !(Number(state.token.refresh_token_expires_at) > now)) return false;
  refreshing ??= (async () => {
    try {
      const response = await fetch("/token-refresh", {
        method: "POST",
        headers: { Authorization: `Bearer ${state.token.refresh_token}` }
      });
      let data = {};
      try {
        data = await response.json();
      } catch {}
      if (response.ok && data.status === 1 && data.message?.access_token) {
        Object.assign(state.token, data.message);
        writeStorage(TOKEN_KEY, state.token);
        return true;
      }
      if (window.AtomAccount.blocked({ status: response.status, message: data.message })) accountBlocked();
      return ![400, 401, 403].includes(response.status);
    } catch {
      return true;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}
function loginExpired(error) {
  if (error?.blocked) return accountBlocked();
  if (window.AtomAccount.blockedOpen()) return; // already signed out as blocked: no "Session expired" on top
  logout(false);
  toast(EXPIRED_MESSAGE, true);
}
// a deactivated or deleted account (account.js recognises it): sign out and show "Account blocked" until OK; returns the error to throw
function accountBlocked() {
  if (state.token) logout(false);
  window.AtomAccount.showBlocked();
  return Object.assign(new Error(window.AtomAccount.BLOCKED_MESSAGE), { blocked: true, status: 403 });
}
async function api(path, { method = "GET", query, body, auth = true, bearerToken, signal, quiet = false } = {}, isRetry = false) {
  if (auth && !bearerToken && state.token?.access_token && !(await keepAlive())) {
    loginExpired();
    throw new Error(EXPIRED_MESSAGE);
  }
  const url = new URL(path, location.origin);
  Object.entries(query || {}).forEach(([k, v]) => {
    if (v !== "" && v != null) url.searchParams.set(k, typeof v === "object" ? JSON.stringify(v) : v);
  });
  const headers = {};
  if (auth && (bearerToken || state.token?.access_token))
    headers.Authorization = `Bearer ${bearerToken || state.token.access_token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal
  });
  let data = {};
  try {
    data = await response.json();
  } catch {}
  if (window.AtomAccount.blocked({ status: response.status, message: data.message })) throw accountBlocked();
  if (response.status === 401 && auth && !bearerToken && state.token) {
    if (!isRetry && (await keepAlive(true))) return api(path, { method, query, body, auth, bearerToken, signal, quiet }, true);
    loginExpired();
    throw new Error(EXPIRED_MESSAGE);
  }
  if (!response.ok || data.status !== 1) {
    const message = errorMessage(data, response.status);
    if (auth && !quiet)
      showBlockingError(
        decodeURIComponent(`${url.pathname}${url.search}`),
        typeof data?.message === "string" ? data.message : message
      );
    throw new Error(message);
  }
  return data.message;
}
function options(target, map, first) {
  target.innerHTML = first ? `<option value="">${first}</option>` : "";
  Object.entries(map).forEach(([value, label]) => target.add(new Option(label, value)));
}
function taskMapping(column) {
  return state.mapping?.task?.[column] || {};
}
function storedUser() {
  return storedJson(PROFILE_KEY);
}
function refreshOptions(target, map, first) {
  const current = target.value;
  options(target, map, first);
  if (current && Object.hasOwn(map, current)) target.value = current;
}
function refreshStatusOptions(target, first) {
  const current = target.value,
    map = taskMapping("status"),
    ordered = kanbanStatuses();
  target.innerHTML = first ? `<option value="">${first}</option>` : "";
  ordered.forEach(([value, label]) => target.add(new Option(label, value)));
  if (current && Object.hasOwn(map, current)) target.value = current;
}
function applyInfo(info) {
  state.mapping = info.label || {};
  refreshStatusOptions($("statusFilter"), "Status");
  refreshOptions($("priorityFilter"), taskMapping("priority"), "Priority");
  refreshOptions($("taskPriority"), taskMapping("priority")); // no placeholder: a task starts on Medium (PRIORITY_DEFAULT, the column default), as Status starts on To Do
  refreshStatusOptions($("taskStatus"));
}
/* ==== synced options ==== */
// users (assignees) from /private/user-read and tags from /private/object-group/task (labels from /info): kept in IndexedDB, read once on open, downloaded again by Sync
function applyOptions(options) {
  state.options = options;
  applyInfo(window.AtomSync.info(STORAGE_KEY)); // labels from /info, saved by Sync before refresh()
  applyUsers(options.users);
  applyTags(options.tags);
  // a cut list says so under its choices (picker.js data-note): users by username, tags the most used
  const note = (more, count, what) => (more ? `Showing the first ${count.toLocaleString("en-US")} ${what}` : "");
  ["assigneeFilter", "calendarAssignee", "taskAssignee"].forEach(id => ($(id).dataset.note = note(options.users_has_more, options.users?.length || 0, "users")));
  $("tagFilter").dataset.note = note(options.tags_has_more, options.tags?.length || 0, "tags (the most used)");
}
async function loadOptions(force = false) {
  const cached = !force && (state.options || (await cacheGet(OPTIONS_RECORD)));
  if (cached) {
    if (cached !== state.options) applyOptions(cached);
    return;
  }
  const options = await readOptions();
  applyOptions(options);
  await cacheSet(OPTIONS_RECORD, options);
}
// the options the page keeps: {users, users_has_more, tags, tags_has_more}. Users: every user of the page's role by username (deactivated ones too, so old tasks keep their names),
// 1,000 a call after the cursor, at most OPTION_LIMIT (users_has_more when cut). Tags: [{tag, count}] by name, the 1,000 most used (Electron's most groups a call; tags_has_more when cut)
const OPTION_LIMIT = 50000;
async function readOptions() {
  const tagRead = api("/private/object-group/task", { query: { group: "tags", limit: 1000 } }),
    users = [];
  tagRead.catch(() => {}); // a failure is thrown where it is awaited below
  let after = null;
  do {
    const page = await api("/private/user-read", { query: { filter: [["role", "=", PULSE_ROLE]], column: "id,username,name,deactivated_at", order: "username", limit: 1000, ...(after ? { after } : {}) } });
    users.push(...page.rows);
    after = page.after;
  } while (after && users.length < OPTION_LIMIT);
  const tags = await tagRead;
  return {
    users,
    users_has_more: !!after,
    tags: tags.rows.filter(row => row.tags != null && row.tags !== "").map(row => ({ tag: row.tags, count: row.count })).sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0)),
    tags_has_more: !!tags.is_more
  };
}
function userName(id) {
  const user = state.userById.get(String(id));
  return user ? user.name || user.username || `User ${id}` : id ? `User ${id}` : "Unassigned";
}
function sameUser(id) {
  return id != null && state.profile?.id != null && String(id) === String(state.profile.id);
}
// permissions an admin grants (users.permissions, from the profile; Sync refreshes it): Electron's admin route ids, 30 /admin/object-update/{table} edits and 32 /admin/object-delete/{table} deletes anyone's task and comment
const PERMISSION_UPDATE = 30,
  PERMISSION_DELETE = 32;
function hasPermission(id) {
  return (state.profile?.permissions || []).map(Number).includes(id);
}
// how this user may change a row: "any" (the permission, checked first: Electron's /admin/object-update/{table} and /admin/object-delete/{table}), else as its owner
// (created_by_id, or assigned_to_id for a task: Electron's /my/object-* routes check it, owner=<column>), else "" (not at all)
function rowColumn(row, permission, isTask) {
  if (!row) return "";
  if (hasPermission(permission)) return "any";
  if (sameUser(row.created_by_id)) return "created_by_id";
  if (isTask && sameUser(row.assigned_to_id)) return "assigned_to_id";
  return "";
}
// every user sees the same buttons, menus and drag; one who may not change a row is told so when they try (the server refuses them too)
const TASK_NOT_ALLOWED = "Only the task creator or assignee can update this task (or a user granted permission 30)";
function taskOwnershipColumn(task) {
  return rowColumn(task, PERMISSION_UPDATE, true);
}
function taskDeleteColumn(task) {
  return rowColumn(task, PERMISSION_DELETE, true);
}
function commentColumn(comment, permission) {
  return rowColumn(comment, permission, false);
}
function objectUpdate(table, column, body) {
  return column === "any"
    ? api(`/admin/object-update/${table}`, { method: "PUT", body })
    : api(`/my/object-update/${table}`, { method: "PUT", query: { owner: column }, body });
}
function objectDelete(table, column, ids) {
  return column === "any"
    ? api(`/admin/object-delete/${table}`, { method: "DELETE", query: { id: ids.join(",") } })
    : api(`/my/object-delete/${table}`, { method: "DELETE", query: { id: ids.join(","), owner: column } });
}
function wasUpdated(result, id) {
  return result?.id != null && String(result.id) === String(id); // an update answers {id}
}
function deletedCount(result) {
  return Number.isInteger(result?.deleted) ? result.deleted : null; // a delete answers {deleted: n}
}
function localDate(value) {
  if (!value) return "-";
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return "-";
  const day = String(date.getDate()).padStart(2, "0"),
    month = date.toLocaleDateString("en-US", { month: "short" }),
    year = date.getFullYear();
  return `${day}-${month}-${year}`;
}
function isTaskOverdue(task) {
  if (!task.due_date) return false;
  const doneStatus = doneStatusId(),
    due = new Date(`${task.due_date}T00:00:00`),
    today = new Date();
  today.setHours(0, 0, 0, 0);
  return !Number.isNaN(due.getTime()) && due < today && Number(task.status) !== doneStatus;
}
function timeAgo(value) {
  if (!value) return "-";
  const timestamp = new Date(value).getTime();
  if (Number.isNaN(timestamp)) return "-";
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000)),
    units = [
      [31536000, "yr"],
      [2592000, "mo"],
      [86400, "day"],
      [3600, "hr"],
      [60, "min"],
      [1, "sec"]
    ];
  for (const [size, label] of units)
    if (seconds >= size) {
      const amount = Math.floor(seconds / size),
        unit = label === "day" && amount !== 1 ? "days" : label;
      return `${amount} ${unit} ago`;
    }
  return "0 sec ago";
}
// whole days since the task was created (local calendar days), null when the date is missing
function taskAgeDays(value) {
  const created = new Date(value);
  if (Number.isNaN(created.getTime())) return null;
  const today = new Date(),
    todayDay = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()),
    createdDay = Date.UTC(created.getFullYear(), created.getMonth(), created.getDate());
  return Math.max(0, Math.round((todayDay - createdDay) / 86400000));
}
function taskAgeing(value, compact = false) {
  const days = taskAgeDays(value);
  if (days === null) return "-";
  return compact ? `${days}d` : String(days);
}
// an open task (not Done) created AGE_OLD_DAYS or more days ago: its age shows in red
function isTaskOld(task) {
  const days = taskAgeDays(task.created_at);
  return days !== null && days >= AGE_OLD_DAYS && Number(task.status) !== doneStatusId();
}
// the filter row's dropdowns, in order
const FILTER_SELECTS = ["assigneeFilter", "statusFilter", "priorityFilter", "tagFilter", "dueDateFilter", "createdFilter"];
function filterValues() {
  return {
    priority: $("priorityFilter").value,
    status: $("statusFilter").value,
    assignee: $("assigneeFilter").value,
    tag: $("tagFilter").value,
    dueDate: $("dueDateFilter").value,
    created: $("createdFilter").value,
    search: $("searchFilter").value.trim(),
    searchField: $("searchFilter").value.trim() ? $("searchField").value : ""
  };
}
// the search box says what it searches
function syncSearchField() {
  const id = $("searchField").value === "id";
  $("searchFilter").placeholder = id ? "Task ID, like 132" : "Search task titles…";
  $("searchFilter").setAttribute("aria-label", id ? "Search by task ID" : "Search task titles");
  $("searchFilter").inputMode = id ? "numeric" : "text";
}
function resetSearchField() {
  $("searchField").value = "title";
  syncSearchField();
}
function hasFilterInput() {
  return Object.values(filterValues()).some(Boolean);
}
function syncFilterActions() {
  const enabled = hasFilterInput() || Object.values(state.filters).some(Boolean);
  $("clearFiltersBtn").disabled = !enabled;
  // a filter in use is tinted, as in every app
  for (const id of FILTER_SELECTS) $(id).classList.toggle("filter-applied", !!$(id).value.trim());
  $("myTasksBtn").classList.toggle("filter-applied", !!state.profile?.id && $("assigneeFilter").value === String(state.profile.id));
  $("filterForm").querySelector(".search-box").classList.toggle("filter-applied", !!state.filters.search);
}
function applyTaskFilters(includeSearch = true) {
  const values = filterValues();
  if (!includeSearch) {
    values.search = state.filters.search || "";
    values.searchField = state.filters.searchField || "";
  } else if (values.searchField === "id" && !/^\d+$/.test(values.search)) {
    toast("A task ID is a number, like 132.", true);
    return;
  }
  state.filters = values;
  state.search = values.search;
  syncFilterActions();
  state.page = 1;
  state.taskLayout === "kanban" ? loadKanban(true) : loadTasks();
}

/* ==== login, profile and account ==== */
function profileAllowed(user) {
  return Number(user?.role) === PULSE_ROLE && !user.deactivated_at && !user.deleted_at;
}
function applyProfile(user) {
  state.profile = user;
  writeStorage(PROFILE_KEY, user);
  $("avatarText").textContent = initials(user.username || "U");
}
// open: the profile and the synced options from the browser at once, the live list from the server; a fresh login (or no saved data) runs the first sync.
// A shared link (?task_id=) opens only that task (its read and its comments, at the same time); the board loads when the task is closed
async function startApp(freshLogin = false) {
  showApp();
  state.boardDeferred = !!sharedTaskId();
  const showBoard = () => (state.boardDeferred ? null : showView("tasks"));
  try {
    const cachedUser = !freshLogin && storedUser();
    if (cachedUser) applyProfile(cachedUser);
    else {
      const user = await api("/my/profile");
      if (window.AtomAccount.blocked({ user })) {
        accountBlocked();
        return;
      }
      if (!profileAllowed(user)) {
        logout(false);
        toast("Pulse access is unavailable.", true);
        return;
      }
      applyProfile(user);
    }
    const cachedOptions = !freshLogin && (await cacheGet(OPTIONS_RECORD));
    if (cachedOptions) {
      applyOptions(cachedOptions);
      await showBoard();
    } else {
      // the first sync: /info first (the status labels are the board's columns), then the options and the board together
      await window.AtomSync.loadInfo(STORAGE_KEY);
      applyInfo(window.AtomSync.info(STORAGE_KEY));
      await Promise.all([loadOptions(true), showBoard()]);
      writeStorage(SYNCED_AT_KEY, Date.now());
      if (!state.boardDeferred) renderTasks();
    }
  } catch (error) {
    toast(error.message, true);
  }
  if (!state.token) return;
  autoSync();
  await openSharedTask();
}
function showApp() {
  $("loginView").classList.add("hidden");
  $("appView").classList.remove("hidden");
}
function closeAccountMenu() {
  $("accountMenu").classList.add("hidden");
  $("accountBtn").setAttribute("aria-expanded", "false");
}
// #accountDialog: My profile and Update password
function closeAccountDialog() {
  closeDialog("accountDialog");
  $("accountDialogBody").replaceChildren();
}
// Password boxes in the account dialog get the login's show/hide eye at their end, so every password field looks and works the same
const EYE_SHOW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>', EYE_HIDE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 3 18 18"/><path d="M10.6 5.2A11.4 11.4 0 0 1 12 5c6.5 0 10 7 10 7a17.4 17.4 0 0 1-2.1 3.1M6.6 6.6C3.7 8.5 2 12 2 12s3.5 7 10 7a9.8 9.8 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
// a × on the right of every editable text field in the account dialog, shown while it has text: it empties the field and keeps the focus
// (password fields have their eye, search boxes their own ×; locked fields and text areas get none), the same in every app
// a × in every editable text field of the page (login, dialogs, filters, fields added later), shown while it has text; the search box keeps its own
function inputClears(root) {
  for (const input of root.querySelectorAll('input:not([type]),input[type="text"],input[type="email"],input[type="tel"],input[type="url"],input[type="search"],input[type="number"],input[type="password"]')) {
    if (input.disabled || input.readOnly || input.closest(".input-clear-wrap, .search-box")) continue;
    const wrap = document.createElement("span"), button = document.createElement("button");
    wrap.className = "input-clear-wrap";
    input.replaceWith(wrap);
    button.type = "button";
    button.className = input.type === "search" || /search|filter/i.test(input.placeholder + " " + (input.getAttribute("aria-label") || "")) ? "input-clear search" : "input-clear"; // a search field's × is red
    button.setAttribute("aria-label", "Clear");
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    wrap.append(input, button);
    const show = () => { button.hidden = !input.value; };
    button.addEventListener("click", () => { input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true })); input.focus(); });
    input.addEventListener("input", show);
    input.addEventListener("focus", show); // a value set by the page's code shows its × once the field is used
    show();
  }
}
inputClears(document.body);
new MutationObserver((changes) => { for (const change of changes) for (const node of change.addedNodes) if (node.nodeType === 1 && !node.matches(".input-clear-wrap")) inputClears(node.matches("input") ? node.parentNode : node); }).observe(document.body, { childList: true, subtree: true });
function passwordEyes(root) {
  for (const input of root.querySelectorAll('input[type="password"]')) {
    const wrap = document.createElement("span"), button = document.createElement("button");
    wrap.className = "password-field";
    button.type = "button";
    button.className = "password-eye";
    const draw = () => { const shown = input.type === "text"; button.innerHTML = shown ? EYE_HIDE : EYE_SHOW; button.setAttribute("aria-label", shown ? "Hide password" : "Show password"); button.setAttribute("aria-pressed", String(shown)); };
    button.addEventListener("click", () => { input.type = input.type === "password" ? "text" : "password"; draw(); input.focus(); });
    input.replaceWith(wrap);
    wrap.append(input, button);
    draw();
  }
}
function openAccountDialog(title, subtitle, html, actions = "") {
  closeAccountMenu();
  // already showing (My profile → Edit, My profile → password): swap the content, no close and reopen, so no flash
  if (!$("accountDialog").open) closeAccountDialog();
  document.getElementById("accountDialog").style.height = ""; // only My profile keeps a fixed height
  $("accountDialogTitle").textContent = title;
  $("accountDialogSub").textContent = subtitle;
  $("accountDialogSub").classList.toggle("hidden", !subtitle);
  $("accountDialogBody").innerHTML = html;
  passwordEyes($("accountDialogBody"));
  inputClears($("accountDialogBody"));
  $("accountDialogActions").innerHTML = actions;
  $("accountDialogActions").classList.toggle("hidden", !actions);
  openDialog("accountDialog");
}
// My profile: the signed-in user's rows ("-" when empty); only the password and the Profile columns change
function accountRole(user) {
  const label = window.AtomSync.info(STORAGE_KEY).label?.users?.role?.[user.role]; // the label from /info, saved by Sync; only the number before the first Sync
  return user.role == null ? "" : label ? `${user.role} (${label})` : String(user.role); // the number first, the label in brackets
}
// Permissions, in My profile and User management: a ✓ when the user holds any (a click lists them), a ✗ when none
function accountPermissions(user) {
  const ids = Array.isArray(user.permissions) ? user.permissions : [];
  return ids.length ? '<button class="permissions-open" type="button" data-user="' + usersEsc(String(user.id)) + '" data-permissions="' + usersEsc(ids.join(",")) + '" aria-label="Show permissions" title="Show permissions">✓</button>' : '<span class="permissions-none" title="No permissions">✗</span>';
}
// a user's permissions: a table of each id and its name from /info (permission: the route each id lets the user call, saved by Sync; "-" without one), over the dialog it was opened from
function permissionsOpen(button) {
  const names = window.AtomSync.info(STORAGE_KEY).permission || {},
    ids = button.dataset.permissions.split(",").map(Number).sort((x, y) => x - y);
  usersSmallDialog("Permissions", "ID " + button.dataset.user, '<table class="permissions-table"><thead><tr><th>ID</th><th>Name</th></tr></thead><tbody>' + ids.map(id => "<tr><td>" + id + "</td><td>" + usersEsc(names[id] ?? "-") + "</td></tr>").join("") + "</tbody></table>");
}
document.addEventListener("click", event => {
  const button = event.target.closest(".permissions-open");
  if (button) permissionsOpen(button);
});
// one row list for My profile and Sync, the same .kv-list in every app: an icon and the label on the left, the value on the right
const KV_ICONS = {
  "Gender": '<circle cx="12" cy="9" r="5"/><path d="M12 14v7M9 18h6"/>',
  "Date of birth": '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  "Profile pic": '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
  "Website": '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  "Address": '<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11Z"/><circle cx="12" cy="10" r="2.5"/>',
  "State": '<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3z"/><path d="M9 3v15M15 6v15"/>',
  "Postal code": '<path d="M4 7h16v12H4z"/><path d="M8 11h8M8 15h5"/>',
  "Language": '<path d="M4 5h8M8 3v2M6 5c0 4 3 7 6 8M10 5c-1 4-4 7-6 8"/><path d="m13 21 4-9 4 9M14.5 18h5"/>',
  "Time zone": '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  "Currency": '<circle cx="12" cy="12" r="9"/><path d="M15 9.5a3 3 0 0 0-3-1.5c-1.7 0-3 .9-3 2s1.3 1.8 3 2 3 .9 3 2-1.3 2-3 2a3 3 0 0 1-3-1.5M12 6v2M12 16v2"/>',
  "X": '<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
  "LinkedIn": '<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
  "Facebook": '<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
  "Instagram": '<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
  "GitHub": '<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
  "YouTube": '<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
  "Behance": '<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
  Name: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  Username: '<circle cx="12" cy="12" r="4"/><path d="M16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1"/>',
  Email: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  Mobile: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
  Created: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18"/>',
  "Job title": '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/>',
  City: '<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11Z"/><circle cx="12" cy="10" r="2.5"/>',
  Country: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  About: '<path d="M4 6h16M4 11h16M4 16h10"/>',
  Role: '<path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6l-7-3Z"/>',
  Permissions: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M14 9l2 2"/>',
  ID: '<path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/>',
  Password: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'
};
function accountRows(rows) {
  return '<div class="kv-list">' + rows.map(([label, value, html]) => '<div class="kv-row"><span class="kv-label"><svg viewBox="0 0 24 24" aria-hidden="true">' + (KV_ICONS[label] || "") + '</svg>' + escapeHtml(label) + '</span><span class="kv-value">' + (html || (value ? escapeHtml(value) : "-")) + '</span></div>').join("") + '</div>';
}
// Profile: the users columns a user changes without OTP:
// [column, label, max length]; Electron's users columns a user changes (name, email, mobile).
// Edit turns the same rows into inputs, in place (the label stays on the left); Save sends only the changed ones (PUT /my/profile-update; an emptied field is null), then reloads the profile.
const byId = id => document.getElementById(id); // these dialogs are drawn again each time: look the elements up fresh
const PROFILE_GROUPS = [
  ["Personal details", [["name", "Name", 120]]],
  ["Contact", [["email", "Email", 200], ["mobile", "Mobile", 20]]],
]; // My profile's cards, [card, [[column, label, kind]]]: kind a max length, "date", or "gender" (users.gender's labels from /info)
const PROFILE_FIELDS = PROFILE_GROUPS.flatMap(([, fields]) => fields); // every field, for User management's Edit profile
const LINK_CHECK = [/^https?:\/\/\S+$/, "Must be a link starting with https://"];
const PROFILE_CHECK = { email: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Email must look like name@example.com"], mobile: [/^\+?[0-9][0-9 -]{5,19}$/, "Mobile must be 6-20 digits (spaces, dashes and a leading + allowed)"] }; // the same rules as Electron's checks users_email_format and users_mobile_format
function profileCreated(iso) {
  if (!iso) return "-";
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 864e5);
  return '<span title="' + escapeHtml(new Date(iso).toLocaleString()) + '">' + (days <= 0 ? "Today" : days === 1 ? "Yesterday" : days + " days ago") + "</span>";
}
// My profile is the whole user, in the users row's order, in four cards: Account (ID, Created: fixed), Login details (Username, Password), Access (Role, Permissions: set by
// an admin) and Profile (the columns below). Only two things change, each from the pencil in its own card: the password (Update password) and the Profile columns (Edit profile). The same in every app.
function profileGroup(title, html, action = "") {
  return '<div class="kv-section"><div class="kv-group-head"><p class="kv-group">' + title + "</p>" + action + "</div>" + html + "</div>"; // a caption (and its card's pencil) over its own card
}
function profileHead(user) {
  return profileGroup("Identity", accountRows([["ID", "", idCopyMarkup(user.id)], ["Created", "", profileCreated(user.created_at)]]))
    + profileGroup("Access", accountRows([["Role", accountRole(user)], ["Permissions", "", accountPermissions(user)]]))
    + '</div><div class="pf-pane" id="pfLogin">' // the Login tab
    + profileGroup("Login details", accountRows([["Username", "", usernameCopyMarkup(user.username)], ["Password", "", '<span class="profile-secret">••••••••</span><button id="changePasswordBtn" class="profile-edit" type="button" aria-label="Change password"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 20 4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z"/><path d="m14 7 3 3"/></svg></button>']]));
}
// My profile in three tabs, Login (Login details), Account (Identity, Access) and Profile; the dialog keeps the Account tab's height on all (a long Profile scrolls inside). Edit profile comes back to Profile.
function openMyProfile(tab) {
  const user = (state.profile || storedUser()) || {};
  openAccountDialog("My profile", "", '<div class="pf-tabs" role="tablist"><button type="button" role="tab" id="pfTabLogin">Login</button><button type="button" role="tab" id="pfTabAccount">Account</button><button type="button" role="tab" id="pfTabProfile">Profile</button></div>'
    + '<div class="pf-pane" id="pfAccount">' + profileHead(user) + '</div><div class="pf-pane" id="pfProfile">' + PROFILE_GROUPS.map(([card, fields], i) => profileGroup(card, accountRows(fields.map(([key, label, kind]) => [label, profileShow(key, kind, user)])), '<button id="editProfileBtn' + i + '" class="profile-edit" type="button" aria-label="Edit ' + card.toLowerCase() + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 20 4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z"/><path d="m14 7 3 3"/></svg></button>')).join("") + '</div>', "");
  document.getElementById("pfTabAccount").addEventListener("click", () => profileTab("account"));
  document.getElementById("pfTabLogin").addEventListener("click", () => profileTab("login"));
  document.getElementById("pfTabProfile").addEventListener("click", () => profileTab("profile"));
  profileTab("account");
  document.getElementById("accountDialog").style.height = document.getElementById("accountDialog").offsetHeight + "px";
  profileTab(tab === "account" || tab === "profile" ? tab : "login");
  PROFILE_GROUPS.forEach((group, i) => byId("editProfileBtn" + i).addEventListener("click", () => openProfileForm(i)));
  bindUsernameCopy(user.username);
  bindIdCopy(user.id);
  byId("changePasswordBtn").addEventListener("click", openPassword);
}
function profileTab(tab) {
  for (const [name, pane, button] of [["account", "pfAccount", "pfTabAccount"], ["login", "pfLogin", "pfTabLogin"], ["profile", "pfProfile", "pfTabProfile"]]) {
    document.getElementById(pane).hidden = name !== tab;
    document.getElementById(button).setAttribute("aria-selected", String(name === tab));
  }
}
// Gender: its label from users.gender's labels (/info, saved by Sync); in a form a choice of those labels; a date a date picker
const genderLabels = () => window.AtomSync.info(STORAGE_KEY).label?.users?.gender || {};
function profileShow(key, kind, user) {
  return kind === "gender" && user[key] != null ? genderLabels()[String(user[key])] || String(user[key]) : user[key];
}
function profileSpecialInput(id, kind, label, value) {
  return kind === "gender"
    ? '<select class="kv-input" id="' + id + '" aria-label="' + label + '"><option value="">-</option>' + Object.entries(genderLabels()).map(([code, name]) => '<option value="' + escapeHtml(code) + '"' + (String(value ?? "") === code ? " selected" : "") + ">" + escapeHtml(name) + "</option>").join("") + "</select>"
    : '<input class="kv-input" id="' + id + '" type="date" aria-label="' + label + '" value="' + escapeHtml(value ?? "") + '">';
}
function profileRead(id, kind) {
  const raw = byId(id).value.trim();
  return raw === "" ? null : kind === "gender" ? Number(raw) : raw;
}
function openProfileForm(group) {
  const [card, fields] = PROFILE_GROUPS[group]; // one card's fields
  const user = (state.profile || storedUser()) || {},
    countries = window.AtomSync.info(STORAGE_KEY).countries || [], // options.country from /info, saved by Sync
    // Country: a searchable list (js/picker.js) of the saved countries, plus no country and the user's own value if it is not in the list; a text box before the first Sync
    countrySelect = label => '<select class="kv-input" id="profile-country" aria-label="' + label + '" data-searchable><option value="">No country</option>' + [...new Set([user.country, ...countries].filter(Boolean))].map(name => '<option' + (name === user.country ? " selected" : "") + ">" + escapeHtml(name) + "</option>").join("") + "</select>",
    input = (key, max, label) => (key === "country" && countries.length ? countrySelect(label) : key === "about" ? '<textarea class="kv-input" id="profile-' + key + '" aria-label="' + label + '" maxlength="' + max + '" rows="3">' + escapeHtml(user[key] ?? "") + "</textarea>" : '<input class="kv-input" id="profile-' + key + '" aria-label="' + label + '" type="' + (key === "email" ? "email" : key === "mobile" ? "tel" : "text") + '" maxlength="' + max + '" value="' + escapeHtml(user[key] ?? "") + '">');
  openAccountDialog("Edit " + card.toLowerCase(), "", '<form id="profileForm" class="profile-form" novalidate>' + accountRows(fields.map(([key, label, max]) => [label, "", max === "gender" || max === "date" ? profileSpecialInput("profile-" + key, max, label, user[key]) : input(key, max, label)])) + '<p id="profileError" class="error hidden" role="alert"></p></form>', '<button id="cancelProfileBtn" type="button">Cancel</button><button id="saveProfileBtn" class="primary" type="submit" form="profileForm">Save</button>');
  byId("profileForm").elements[0].focus(); // Name: the first field the user can change
  byId("cancelProfileBtn").addEventListener("click", () => openMyProfile("profile"));
  byId("profileForm").addEventListener("submit", async event => {
    event.preventDefault();
    const saved = (state.profile || storedUser()) || {},
      changes = {},
      showError = text => {
        byId("profileError").textContent = text;
        byId("profileError").classList.toggle("hidden", !text);
      };
    for (const [key, , kind] of fields) {
      const value = profileRead("profile-" + key, kind);
      if (value !== (saved[key] ?? null)) changes[key] = value;
    }
    const failed = Object.entries(changes).find(([key, value]) => value && PROFILE_CHECK[key] && !PROFILE_CHECK[key][0].test(value));
    if (failed) return showError(PROFILE_CHECK[failed[0]][1]);
    if (!Object.keys(changes).length) {
      openMyProfile("profile");
      toast("No changes");
      return;
    }
    byId("saveProfileBtn").disabled = true;
    try {
      await api("/my/profile-update", { method: "PUT", body: changes, quiet: true });
      applyProfile({ ...state.profile, ...changes }); // the server keeps what was sent: no profile read
      openMyProfile("profile");
      toast("Profile updated");
    } catch (failure) {
      if (!byId("profileError").isConnected) return;
      showError(failure.message);
      byId("saveProfileBtn").disabled = false;
    }
  });
}
// the Username row in My profile: the username with a copy button
function usernameCopyMarkup(username) {
  return username ? '<span>' + escapeHtml(username) + '</span><button id="copyUsernameBtn" class="profile-edit" type="button" aria-label="Copy username" title="Copy username"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg></button>' : "-";
}
function bindUsernameCopy(username) {
  byId("copyUsernameBtn")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(username);
      toast("Username copied");
    } catch {
      toast("Couldn't copy the username", true);
    }
  });
}
// the ID row in My profile: the users id, the number User management shows, with a copy button like Username
function idCopyMarkup(id) {
  return id != null ? '<span>' + escapeHtml(String(id)) + '</span><button id="copyIdBtn" class="profile-edit" type="button" aria-label="Copy ID" title="Copy ID"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg></button>' : "-";
}
function bindIdCopy(id) {
  byId("copyIdBtn")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(String(id));
      toast("ID copied");
    } catch {
      toast("Couldn't copy the ID", true);
    }
  });
}
const USERS_ROLES = [PULSE_ROLE], usersEsc = escapeHtml, usersDialog = openAccountDialog, usersMe = () => state.profile || storedUser() || {}, usersCreate = body => api("/admin/user-create", { method: "POST", body, quiet: true }), usersUpdate = ({ id, ...column }) => "password" in column ? api("/admin/user-password-update", { method: "PUT", body: { id, password: column.password }, quiet: true }) : "deactivated_at" in column ? (column.deactivated_at ? api("/admin/user-deactivate", { method: "PUT", body: { id, reason: USERS_DEACTIVATE_REASON }, quiet: true }) : api("/admin/user-activate", { method: "PUT", body: { id }, quiet: true })) : api("/admin/user-update", { method: "PUT", body: { id, ...column }, quiet: true }), USERS_DEACTIVATE_REASON = "Deactivated in User management", usersCountries = () => window.AtomSync.info(STORAGE_KEY).countries || [], usersToast = toast; // this app's names for the shared block below (USERS_ROLES: the roles User management lists and New user creates, the app's login role; usersMe: the signed-in user; usersCreate: Electron's /admin/user-create; usersUpdate: /admin/user-update for the profile columns, /admin/user-password-update for {password}, /admin/user-deactivate (with USERS_DEACTIVATE_REASON, the reason the route requires: the form asks for none) or /admin/user-activate for {deactivated_at}; usersCountries: the saved country list My profile uses)
// User management (header Users button): ID, Created, Username, Role, Permissions (the numbers as stored), Last active, Status and Action of the users of USERS_ROLES (the header lists them), from Electron's /private/user-read (any logged-in user), newest first,
// USERS_PAGE_SIZE a page after the cursor (the answer's after). The search (one column: Username; Enter or →, never while typing) and the status are filters on the server,
// so ten users or a million work the same; each change starts again at page 1. Clear filters (right) puts every filter back to its default.
const USERS_PAGE_SIZE = 25;
let usersView = { cursors: [null], page: 1, seq: 0, search: "", rows: [] }; // cursors[n]: the after that opens page n + 1; search: what → last sent; rows: the page on screen
// Last active (users.last_active_at, which Electron updates at most every minute while the user's page calls /my/profile): N sec, min, hr or days ago; the date and time on hover; "Never" when empty
function usersAgo(iso) {
  if (!iso) return '<span class="users-muted">Never</span>';
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000)), days = Math.floor(seconds / 86400);
  return '<span title="' + usersEsc(new Date(iso).toLocaleString()) + '">' + (seconds < 60 ? seconds + " sec ago" : seconds < 3600 ? Math.floor(seconds / 60) + " min ago" : seconds < 86400 ? Math.floor(seconds / 3600) + " hr ago" : days + (days === 1 ? " day ago" : " days ago")) + "</span>";
}
function openUserManagement() {
  usersDialog("User management", (USERS_ROLES.length > 1 ? "Roles: " : "Role: ") + USERS_ROLES.join(", "), '<div class="users-manage"><form id="usersSearchForm" class="users-tools"><div class="search-box"><select id="usersSearchField" class="search-field" aria-label="Search by"><option value="username">Username</option></select><input id="usersSearch" class="search-input" type="text" placeholder="Search" aria-label="Search value" maxlength="254" autocomplete="off"><button class="search-clear" type="button" aria-label="Clear search" title="Clear search"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg></button><button class="search-submit" type="submit" aria-label="Search" title="Search"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button></div><select id="usersStatus" class="kv-input" aria-label="Status"><option value="">All</option><option value="active">Active</option><option value="inactive">Inactive</option></select><button id="usersClear" class="btn users-clear" type="button" disabled>Clear filters</button><button id="usersRefresh" class="btn secondary users-refresh" type="button" aria-label="Refresh the list" title="Refresh the list"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M8 16H3v5"/></svg></button>' + '<button id="usersNew" class="btn users-new" type="button">New user</button>' + '</form><div class="users-table-wrap"><table class="users-table"><thead><tr><th>ID</th><th>Created</th><th>Username</th><th>Role</th><th>Permissions</th><th>Last active</th><th>Status</th><th class="users-row-action">Action</th></tr></thead><tbody id="usersRows"></tbody></table></div><div class="pager users-pager" role="group" aria-label="Pages"><button id="usersPrev" class="btn secondary pager-btn" type="button" aria-label="Previous page"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg></button><span id="usersPage" class="pager-label"></span><button id="usersNext" class="btn secondary pager-btn" type="button" aria-label="Next page"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg></button></div></div>');
  usersView.search = "";
  byId("usersSearchForm").addEventListener("submit", event => {
    event.preventDefault();
    usersView.search = byId("usersSearch").value.trim();
    usersLoad(1);
  });
  byId("usersSearchField").addEventListener("change", () => {
    byId("usersSearch").placeholder = "Search";
    if (usersView.search) byId("usersSearchForm").requestSubmit(); // a search already sent runs again on the new column
  });
  byId("usersStatus").addEventListener("change", () => usersLoad(1));
  byId("usersSearch").addEventListener("input", usersClearState);
  byId("usersClear").addEventListener("click", () => {
    // every filter back to its default (any filter added later resets here too), then page 1
    byId("usersSearchField").value = "username";
    byId("usersSearch").value = "";
    byId("usersSearch").placeholder = "Search";
    byId("usersStatus").value = "";
    usersView.search = "";
    usersLoad(1);
  });
  byId("usersRefresh").addEventListener("click", () => usersLoad(1));
  byId("usersNew").addEventListener("click", () => (usersCanCreate() ? openUserCreate() : usersToast(USERS_NOT_ALLOWED, true)));
  byId("usersRows").closest(".users-table-wrap").addEventListener("scroll", usersMenuClose);
  byId("usersRows").addEventListener("click", event => {
    const cell = event.target.closest("td");
    if (cell && !cell.classList.contains("users-row-action") && !cell.classList.contains("users-permissions") && cell.scrollWidth > cell.clientWidth) usersCellOpen(cell); // a cut value (it ends in "…") opens in full in its own dialog
    const button = event.target.closest(".users-action"),
      user = button && usersView.rows.find(row => String(row.id) === button.dataset.id);
    if (user) usersCanUpdate() ? usersMenuOpen(button, user) : usersToast(USERS_NOT_ALLOWED, true);
  });
  byId("usersPrev").addEventListener("click", () => usersLoad(usersView.page - 1));
  byId("usersNext").addEventListener("click", () => usersLoad(usersView.page + 1));
  usersLoad(1);
}
// every user sees the same list, New user and the Action column; one without the permission is told so when they click (the server refuses them too)
const USERS_NOT_ALLOWED = "You are not allowed to do this. Ask an admin for access.";
// New user: only for a user granted Electron's /admin/user-create (permission 17; without it, a click tells them so); username and password, the role fixed to USERS_ROLES (Role is the first field, always shown: disabled with one role, a choice when the app lists
// several, each as `2 (General)` from /info). Saved, it goes back to the list, page 1, where the new user is first
const USERS_CREATE_PERMISSION = 17;
function usersCanCreate() {
  return (usersMe().permissions || []).map(Number).includes(USERS_CREATE_PERMISSION);
}
function openUserCreate() {
  const roles = USERS_ROLES,
    role = '<div class="field"><label for="usersNewRole">Role</label><select id="usersNewRole" class="kv-input"' + (roles.length > 1 ? "" : " disabled") + ">" + roles.map(value => '<option value="' + value + '">' + usersEsc(accountRole({ role: value })) + "</option>").join("") + "</select></div>"; // always shown, first: disabled while the app has one role, a choice once USERS_ROLES lists several
  usersDialog(
    "New user",
    (roles.length > 1 ? "Roles: " : "Role: ") + roles.join(", "),
    '<form id="usersNewForm" class="account-form" novalidate>' + role + '<div class="field"><label for="usersNewUsername">Username</label><input id="usersNewUsername" type="text" autocomplete="off" spellcheck="false" maxlength="254" required></div><div class="field"><label for="usersNewPassword">Password</label><input id="usersNewPassword" type="password" autocomplete="new-password" maxlength="120" required></div><p id="usersNewError" class="error hidden" role="alert"></p></form>',
    '<button id="usersNewCancel" type="button">Cancel</button><button id="usersNewSave" class="primary" type="submit" form="usersNewForm">Create user</button>'
  );
  byId("usersNewUsername").focus();
  byId("usersNewCancel").addEventListener("click", openUserManagement);
  byId("usersNewForm").addEventListener("submit", async event => {
    event.preventDefault();
    const username = byId("usersNewUsername").value.trim(),
      password = byId("usersNewPassword").value,
      error = !username || /\s/.test(username) ? "Enter a username without spaces" : /\s/.test(password) || password.length < 8 || password.length > 120 ? "Password: 8–120 characters, no spaces" : "";
    byId("usersNewError").textContent = error;
    byId("usersNewError").classList.toggle("hidden", !error);
    if (error) return;
    byId("usersNewSave").disabled = true;
    try {
      await usersCreate({ username, password, role: Number(byId("usersNewRole").value) });
      usersToast("User created");
      openUserManagement();
    } catch (failure) {
      if (!byId("usersNewError")?.isConnected) return;
      byId("usersNewError").textContent = failure.message;
      byId("usersNewError").classList.remove("hidden");
      byId("usersNewSave").disabled = false;
    }
  });
}
// Update user: only for a user granted Electron's /admin/user-update (permission 12; without it, the ⋯ tells them so; Reset password, Deactivate and Activate are routes of their own, permissions 13, 15 and 16, which the server checks); the ⋯ in each row's Action column (your own row too: Edit profile and Reset password work, Deactivate says you can't) opens a menu like the account menu:
// Edit profile (every My profile field, PROFILE_FIELDS; only the changed ones are sent), Reset password {id, password}, Deactivate {id, deactivated_at: now} (in red; they can't log in,
// and their page stops at its next token renewal, Sync or write to their own row) or Activate {id, deactivated_at: null}. Each opens its form in the same dialog; the page sends only those columns
// (usersUpdate sends each to its own route). Saved or cancelled, it goes back to the list, page 1
const USERS_UPDATE_PERMISSION = 12;
function usersCanUpdate() {
  return (usersMe().permissions || []).map(Number).includes(USERS_UPDATE_PERMISSION);
}
const USERS_MENU_ICONS = {
  profile: '<path d="m4 20 4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z"/><path d="m14 7 3 3"/>',
  password: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  deactivate: '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>',
  activate: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>'
};
// the row menu: under its ⋯, right-aligned (above it when there is no room below); one open at a time; closes on a second click, a click elsewhere, Escape or scrolling the table
function usersMenuClose() {
  byId("usersMenu")?.remove();
  document.querySelector(".users-action[aria-expanded='true']")?.setAttribute("aria-expanded", "false");
}
function usersMenuOpen(button, user) {
  const wasOpen = button.getAttribute("aria-expanded") === "true";
  usersMenuClose();
  if (wasOpen) return;
  const active = !user.deactivated_at,
    item = (key, label, extra = "") => '<button class="account-menu-item' + extra + '" type="button" role="menuitem" data-action="' + key + '"><svg viewBox="0 0 24 24" aria-hidden="true">' + USERS_MENU_ICONS[key] + "</svg>" + label + "</button>",
    manage = button.closest(".users-manage"),
    menu = document.createElement("div");
  menu.id = "usersMenu";
  menu.className = "account-menu users-menu";
  menu.setAttribute("role", "menu");
  menu.innerHTML = item("profile", "Edit profile") + item("password", "Reset password") + (active ? item("deactivate", "Deactivate", " account-menu-logout") : item("activate", "Activate"));
  manage.append(menu);
  const box = manage.getBoundingClientRect(),
    at = button.getBoundingClientRect(),
    below = at.bottom + 4 + menu.offsetHeight <= box.bottom;
  menu.style.top = (below ? at.bottom - box.top + 4 : at.top - box.top - 4 - menu.offsetHeight) + "px";
  menu.style.right = box.right - at.right + "px";
  button.setAttribute("aria-expanded", "true");
  menu.querySelector("button").focus();
  menu.addEventListener("click", event => {
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (!action) return;
    usersMenuClose();
    if (action === "profile") usersProfileView(user);
    if (action === "password")
      usersUpdateView(user, "Reset password", '<div class="field"><label for="usersPassword">New password</label><input id="usersPassword" type="password" autocomplete="new-password" maxlength="120" required></div><div class="field"><label for="usersPasswordConfirm">Confirm new password</label><input id="usersPasswordConfirm" type="password" autocomplete="new-password" maxlength="120" required></div><p class="field-help">8–120 characters, no spaces. Tell the user their new password.</p>', "Reset password", false, "Password reset", () => {
        const password = byId("usersPassword").value;
        if (/\s/.test(password) || password.length < 8 || password.length > 120) throw new Error("Password: 8–120 characters, no spaces");
        if (password !== byId("usersPasswordConfirm").value) throw new Error("The passwords don't match");
        return { password };
      });
    if (action === "deactivate" && String(user.id) === String(usersMe().id)) return usersToast("You can't deactivate yourself. Ask another user who can update users.", true);
    if (action === "deactivate") usersUpdateView(user, "Deactivate user", '<p class="field-help">They can\'t log in, and are signed out at once. You can activate them again later.</p>', "Deactivate", true, "User deactivated", () => ({ deactivated_at: new Date().toISOString() }));
    if (action === "activate") usersUpdateView(user, "Activate user", '<p class="field-help">They can log in again with their password.</p>', "Activate", false, "User activated", () => ({ deactivated_at: null }));
  });
}
document.addEventListener("click", event => {
  if (byId("usersMenu") && !event.target.closest("#usersMenu, .users-action")) usersMenuClose();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && byId("usersMenu")) {
    event.preventDefault();
    const button = document.querySelector(".users-action[aria-expanded='true']");
    usersMenuClose();
    button?.focus();
  }
}, true);
// Edit profile: the My profile rows as inputs (Country a searchable list of the saved countries), filled from the user's row; Save sends only the changed fields (an emptied one is null)
function usersProfileView(user) {
  const countries = usersCountries(),
    input = (key, max, label) =>
      key === "country" && countries.length
        ? '<select class="kv-input" id="usersProfile-country" aria-label="' + label + '" data-searchable><option value="">No country</option>' + [...new Set([user.country, ...countries].filter(Boolean))].map(name => "<option" + (name === user.country ? " selected" : "") + ">" + usersEsc(name) + "</option>").join("") + "</select>"
        : key === "about"
          ? '<textarea class="kv-input" id="usersProfile-about" aria-label="' + label + '" maxlength="' + max + '" rows="3">' + usersEsc(user.about ?? "") + "</textarea>"
          : '<input class="kv-input" id="usersProfile-' + key + '" aria-label="' + label + '" type="' + (key === "email" ? "email" : key === "mobile" ? "tel" : "text") + '" maxlength="' + max + '" value="' + usersEsc(user[key] ?? "") + '">';
  const fields = PROFILE_FIELDS.filter(([key]) => key in user); // the columns /private/user-read answers (api.json access allowed_column): a column it doesn't show is not edited here
  usersUpdateView(user, "Edit profile", accountRows(fields.map(([key, label, max]) => [label, "", max === "gender" || max === "date" ? profileSpecialInput("usersProfile-" + key, max, label, user[key]) : input(key, max, label)])), "Save", false, "Profile updated", () => {
    const changes = {};
    for (const [key, , kind] of fields) {
      const value = profileRead("usersProfile-" + key, kind);
      if (value !== (user[key] ?? null)) changes[key] = value;
    }
    const failed = Object.entries(changes).find(([key, value]) => value && PROFILE_CHECK[key] && !PROFILE_CHECK[key][0].test(value));
    if (failed) throw new Error(PROFILE_CHECK[failed[0]][1]);
    return changes;
  }, "profile-form");
}
// one action's form: read() returns the columns to send (none: back to the list, "No changes"), or throws the message to show; Cancel goes back to the list
function usersUpdateView(user, title, html, saveLabel, danger, done, read, formClass = "account-form") {
  usersDialog(title, "ID " + user.id, '<form id="usersUpdateForm" class="' + formClass + '" novalidate>' + html + '<p id="usersUpdateError" class="error hidden" role="alert"></p></form>', '<button id="usersUpdateCancel" type="button">Cancel</button><button id="usersUpdateSave" class="' + (danger ? "danger" : "primary") + '" type="submit" form="usersUpdateForm">' + saveLabel + "</button>");
  byId("usersUpdateForm").querySelector("input, select, textarea")?.focus();
  byId("usersUpdateCancel").addEventListener("click", openUserManagement);
  const fail = message => {
    byId("usersUpdateError").textContent = message;
    byId("usersUpdateError").classList.toggle("hidden", !message);
  };
  byId("usersUpdateForm").addEventListener("submit", async event => {
    event.preventDefault();
    let column;
    try {
      column = read();
    } catch (error) {
      fail(error.message);
      return;
    }
    fail("");
    if (!Object.keys(column).length) {
      usersToast("No changes");
      openUserManagement();
      return;
    }
    byId("usersUpdateSave").disabled = true;
    try {
      await usersUpdate({ id: user.id, ...column });
      usersToast(done);
      openUserManagement();
    } catch (failure) {
      if (!byId("usersUpdateError")?.isConnected) return;
      fail(failure.message);
      byId("usersUpdateSave").disabled = false;
    }
  });
}
// Clear filters: enabled while any filter differs from its default (text in the search box, a sent search, a status)
function usersClearState() {
  if (byId("usersClear")) byId("usersClear").disabled = !(byId("usersSearch").value.trim() || usersView.search || byId("usersStatus").value);
}
function usersPager(page, hasNext, loading) {
  if (!byId("usersPage")) return;
  byId("usersPage").textContent = "Page " + page;
  byId("usersPrev").disabled = loading || page <= 1;
  byId("usersNext").disabled = loading || !hasNext;
}
async function usersLoad(page) {
  if (!byId("usersRows")) return; // the dialog was closed
  if (page === 1) usersView.cursors = [null];
  const seq = ++usersView.seq,
    status = byId("usersStatus").value,
    search = usersView.search,
    filter = [USERS_ROLES.length > 1 ? ["role", "in", USERS_ROLES] : ["role", "=", USERS_ROLES[0]], ...(status ? [["deactivated_at", status === "active" ? "is null" : "is not null"]] : []), ...(search ? [[byId("usersSearchField").value, "ilike", `%${search}%`]] : [])],
    after = usersView.cursors[page - 1],
    query = new URLSearchParams({ filter: JSON.stringify(filter), limit: USERS_PAGE_SIZE, ...(after ? { after } : {}) });
  usersPager(page, false, true);
  usersClearState();
  byId("usersRows").closest(".users-table-wrap").setAttribute("aria-busy", "true");
  if (!byId("usersRows").rows.length) byId("usersRows").innerHTML = '<tr><td colspan="' + 8 + '" class="users-note">Loading…</td></tr>';
  try {
    const result = await api("/private/user-read?" + query);
    if (seq !== usersView.seq || !byId("usersRows")) return;
    byId("usersRows").closest(".users-table-wrap").removeAttribute("aria-busy");
    usersView.page = page;
    usersView.cursors[page] = result.after;
    usersView.rows = result.rows;
    usersMenuClose();
    byId("usersRows").innerHTML = result.rows.length
      ? result.rows.map(user => "<tr><td title=\"" + usersEsc(user.id) + "\">" + usersEsc(user.id) + "</td><td>" + profileCreated(user.created_at) + "</td>" + [user.username || "-"].map(text => '<td title="' + usersEsc(text) + '">' + usersEsc(text) + "</td>").join("") + '<td title="' + usersEsc(String(user.role ?? "-")) + '">' + usersEsc(String(user.role ?? "-")) + "</td>" + '<td class="users-permissions">' + accountPermissions(user) + "</td>" + "<td>" + usersAgo(user.last_active_at) + "</td>" + '<td><span class="users-status ' + (user.deactivated_at ? 'is-inactive" title="Inactive since ' + usersEsc(new Date(user.deactivated_at).toLocaleString()) + '">Inactive' : 'is-active">Active') + "</span></td>" + '<td class="users-row-action">' + ('<button class="users-action" type="button" aria-haspopup="menu" aria-expanded="false" data-id="' + usersEsc(user.id) + '" aria-label="Actions for ' + usersEsc(user.username || user.id) + '" title="Actions"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg></button>') + "</td>" + "</tr>").join("")
      : '<tr><td colspan="' + 8 + '" class="users-note">' + (search ? "No results" : "No users") + "</td></tr>";
    usersPager(page, !!result.after, false);
    for (const cell of byId("usersRows").querySelectorAll("td")) cell.classList.toggle("is-cut", cell.scrollWidth > cell.clientWidth);
  } catch (error) {
    if (seq !== usersView.seq || !byId("usersRows")) return;
    byId("usersRows").closest(".users-table-wrap").removeAttribute("aria-busy");
    byId("usersRows").innerHTML = '<tr><td colspan="' + 8 + '" class="users-note error">' + usersEsc(error.message) + "</td></tr>";
    usersPager(usersView.page, false, false);
  }
}
// a cut cell's full value (a long Permissions list, Username, ...): a small dialog over the list, the column as the title, the user as the subtitle, the value wrapped in full;
// ×, Escape or a click outside closes it and the list stays as it was (made once, on first use, so each app's index.html needs nothing)
function usersCellOpen(cell) {
  const user = usersView.rows[cell.parentElement.sectionRowIndex] || {};
  usersSmallDialog(cell.closest("table").tHead.rows[0].cells[cell.cellIndex].textContent, "ID " + user.id, '<p class="users-cell-value">' + usersEsc(cell.textContent) + "</p>");
}
// the small dialog over another one (a cut cell, a user's permissions): title, subtitle, the body; made once, on first use
function usersSmallDialog(title, sub, html) {
  let dialog = byId("usersCellDialog");
  if (!dialog) {
    document.body.insertAdjacentHTML("beforeend", '<dialog id="usersCellDialog" class="modal account-dialog users-cell-dialog" aria-labelledby="usersCellTitle"><div class="modal-header"><div><h2 id="usersCellTitle"></h2><p id="usersCellSub"></p></div><button id="usersCellClose" class="modal-close" type="button" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div><div id="usersCellBody" class="modal-body"></div></dialog>');
    dialog = byId("usersCellDialog");
    byId("usersCellClose").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", event => event.target === dialog && dialog.close());
  }
  byId("usersCellTitle").textContent = title;
  byId("usersCellSub").textContent = sub;
  byId("usersCellBody").innerHTML = html;
  dialog.showModal();
}
byId("userManagement").addEventListener("click", openUserManagement);
// Update password (PUT /my/password-update, which answers a new token pair: the old refresh token stops working): Electron's rule is 8-200 characters; the page keeps to 8-120 without spaces
function openPassword() {
  openAccountDialog(
    "Update password",
    "",
    '<form id="passwordForm" class="account-form" novalidate><div class="field"><label for="newPassword">New password</label><input id="newPassword" type="password" autocomplete="new-password" maxlength="120" required></div><div class="field"><label for="confirmPassword">Confirm new password</label><input id="confirmPassword" type="password" autocomplete="new-password" maxlength="120" required></div><p class="field-help">8–120 characters, no spaces.</p><p id="passwordError" class="error hidden" role="alert"></p></form>',
    '<button id="cancelPasswordBtn" type="button">Cancel</button><button id="savePasswordBtn" class="primary" type="submit" form="passwordForm">Update password</button>'
  );
  byId("newPassword").focus();
  byId("cancelPasswordBtn").addEventListener("click", () => openMyProfile("login"));
  byId("passwordForm").addEventListener("submit", async event => {
    event.preventDefault();
    const password = byId("newPassword").value,
      error =
        /\s/.test(password) || password.length < 8 || password.length > 120
          ? "Use 8–120 characters, no spaces"
          : password !== byId("confirmPassword").value
            ? "Passwords don't match"
            : "";
    byId("passwordError").textContent = error;
    byId("passwordError").classList.toggle("hidden", !error);
    if (error) return;
    byId("savePasswordBtn").disabled = true;
    try {
      const token = state.token;
      Object.assign(token, await api("/my/password-update", { method: "PUT", body: { password }, quiet: true }));
      if (state.token === token) writeStorage(TOKEN_KEY, token);
      openMyProfile("login");
      toast("Password updated");
    } catch (failure) {
      if (!byId("passwordError").isConnected) return;
      byId("passwordError").textContent = failure.message;
      byId("passwordError").classList.remove("hidden");
      byId("savePasswordBtn").disabled = false;
    }
  });
}
function logout(showMessage = true) {
  if (state.exportController) state.exportController.abort();
  state.token = null;
  state.profile = null;
  state.users = [];
  state.userById = new Map();
  state.view = "tasks";
  state.taskLayout = "kanban";
  state.kanbanColumns = new Map();
  state.filters = {};
  state.search = "";
  state.page = 1;
  state.cursors = [null];
  FILTER_SELECTS.forEach(id => ($(id).value = ""));
  $("searchFilter").value = "";
  resetSearchField();
  storageClear();
  document.querySelectorAll("dialog[open]").forEach(dialog => dialog.close());
  $("appView").classList.add("hidden");
  $("loginView").classList.remove("hidden");
  $("password").value = "";
  if (showMessage) toast("Logged out");
}
function applyUsers(users) {
  state.users = users || [];
  state.userById = new Map(state.users.map(user => [String(user.id), user]));
  const select = $("taskAssignee");
  select.innerHTML = '<option value="">Select user</option>';
  state.users.forEach(user => select.add(new Option(user.name || user.username || `User ${user.id}`, user.id)));
  const assigneeFilter = $("assigneeFilter"),
    selected = assigneeFilter.value;
  assigneeFilter.innerHTML = '<option value="">Assignee</option>';
  state.users.forEach(user => assigneeFilter.add(new Option(user.username || `User ${user.id}`, user.id)));
  assigneeFilter.value = selected;
  const calendarAssignee = $("calendarAssignee"),
    calendarSelected = state.calendarAssignee || calendarAssignee.value;
  calendarAssignee.innerHTML = '<option value="">All assignees</option>';
  state.users.forEach(user =>
    calendarAssignee.add(new Option(user.name || user.username || `User ${user.id}`, user.id))
  );
  if ([...calendarAssignee.options].some(option => option.value === String(calendarSelected)))
    calendarAssignee.value = String(calendarSelected);
}
function applyTags(rows) {
  const selected = $("tagFilter").value;
  $("tagFilter").innerHTML = '<option value="">Tag</option>';
  (rows || []).forEach(row => {
    const tag = row.tag;
    if (tag != null && tag !== "") $("tagFilter").add(new Option(`${tag} (${Number(row.count) || 0})`, tag));
  });
  $("tagFilter").value = selected;
}
function chartLabel(column, value) {
  if (value == null) return "Unassigned";
  if (column === "assigned_to_id") return state.userById.get(String(value))?.username || `User ${value}`;
  return taskMapping(column)[value] || String(value);
}
function renderStatusMatrix(target, rows, rowColumn, rowHeading) {
  if (!rows.length) {
    $(target).innerHTML = '<div class="chart-empty">No tasks</div>';
    return;
  }
  const mappedStatuses = Object.keys(taskMapping("status")),
    initialStatuses = mappedStatuses.length
      ? mappedStatuses
      : [...new Set(rows.map(row => String(row.status)))].sort((a, b) => Number(a) - Number(b)),
    done = String(doneStatusId()),
    statuses = [
      ...initialStatuses.filter(status => String(status) !== done),
      ...initialStatuses.filter(status => String(status) === done)
    ],
    counts = new Map(rows.map(row => [`${row[rowColumn]}|${row.status}`, Number(row.count) || 0])),
    totals = statuses.map(status =>
      rows.reduce((total, row) => total + (String(row.status) === String(status) ? Number(row.count) || 0 : 0), 0)
    ),
    grandTotal = totals.reduce((sum, total) => sum + total, 0),
    shown = new Set(statuses.map(String)),
    rowTotals = new Map();
  rows.forEach(row => {
    const key = String(row[rowColumn]);
    rowTotals.set(key, (rowTotals.get(key) || 0) + (shown.has(String(row.status)) ? Number(row.count) || 0 : 0));
  });
  // rows by total, highest first; ties by name
  const rowValues = [...rowTotals.keys()].sort(
    (a, b) => rowTotals.get(b) - rowTotals.get(a) || chartLabel(rowColumn, a).localeCompare(chartLabel(rowColumn, b))
  );
  const body = rowValues
    .map(rowValue => {
      const rowTotal = rowTotals.get(rowValue);
      const label = escapeHtml(chartLabel(rowColumn, rowValue));
      return `<tr><th>${label}</th>${statuses
        .map(status => {
          const count = counts.get(`${rowValue}|${status}`) || 0;
          return `<td><button class="status-matrix-cell" type="button" data-column="${rowColumn}" data-value="${escapeHtml(rowValue)}" data-status="${escapeHtml(status)}"${count ? "" : " disabled"}>${count}</button></td>`;
        })
        .join("")}<td>${rowTotal}</td></tr>`;
    })
    .join("");
  $(target).innerHTML =
    `<table class="status-matrix"><thead><tr><th>${escapeHtml(rowHeading)}</th>${statuses.map(status => `<th>${escapeHtml(chartLabel("status", status))}</th>`).join("")}<th>Total</th></tr></thead><tbody>${body}</tbody><tfoot><tr><th>Total</th>${totals.map(total => `<td>${total}</td>`).join("")}<td>${grandTotal}</td></tr></tfoot></table>`;
}
// the dashboard's shape before its numbers arrive: every assignee at 0, so the dialog opens at its final size
function dashboardFrame() {
  const status = kanbanStatuses()[0]?.[0] ?? 1,
    zeros = (column, values) => values.map(value => ({ [column]: value, status, count: 0 }));
  return { assigneeStatus: zeros("assigned_to_id", [...$("assigneeFilter").options].map(option => option.value).filter(Boolean)) };
}
function renderDashboard(data) {
  renderStatusMatrix("assigneeStatusChart", data.assigneeStatus || [], "assigned_to_id", "Assignee");
}
/* ==== dashboard ==== */
async function loadDashboard(force = false) {
  const requestId = ++state.dashboardRequestId,
    targets = ["assigneeStatusChart"],
    cached = screenGet("dashboard");
  if (cached && !force) renderDashboard(cached);
  else if (!$("assigneeStatusChart").querySelector("table")) renderDashboard(dashboardFrame());
  targets.forEach(id => {
    if (!$(id).querySelector("table")) $(id).innerHTML = '<div class="chart-empty">Loading…</div>';
  });
  targets.forEach(id => $(id).classList.add("is-loading"));
  try {
    const assigneeStatus = await taskCounts(["assigned_to_id", "status"]);
    if (requestId !== state.dashboardRequestId) return false;
    const data = { assigneeStatus };
    screenSet("dashboard", data);
    renderDashboard(data);
    return true;
  } catch (error) {
    if (requestId !== state.dashboardRequestId) return false;
    toast(error.message, true);
    return false;
  } finally {
    if (requestId === state.dashboardRequestId) targets.forEach(id => $(id).classList.remove("is-loading"));
  }
}
async function showView(view) {
  state.view = view;
  if (view === "dashboard") {
    openDialog("dashboardView");
    await loadDashboard();
  } else {
    closeDialog("dashboardView");
    await (state.taskLayout === "kanban" ? loadKanban(true) : loadTasks());
  }
}
function closeDashboard() {
  closeDialog("dashboardView");
  state.view = "tasks";
}
// a task changed: every saved screen may be out of date
function invalidateTaskAggregateCaches() {
  screensClear();
}
function doneStatusId() {
  return TASK_STATUS.DONE;
}
function pendingStatuses() {
  const done = doneStatusId(),
    entries = Object.entries(taskMapping("status")).filter(([id]) => String(id) !== String(done));
  return entries.length
    ? entries
    : [
        ["1", "To Do"],
        ["2", "In Progress"]
      ];
}
function calendarCacheKey() {
  return `status-v2|${localIsoDate(state.calendarMonth).slice(0, 7)}|${state.calendarAssignee || "all"}`;
}
/* ==== calendar ==== */
function renderCalendar(data) {
  const month = state.calendarMonth,
    year = month.getFullYear(),
    monthIndex = month.getMonth(),
    days = new Date(year, monthIndex + 1, 0).getDate(),
    offset = new Date(year, monthIndex, 1).getDay(),
    today = localIsoDate(new Date()),
    statuses = pendingStatuses(),
    counts = new Map();
  (data.rows || []).forEach(row => {
    const date = String(row.due_date ?? "").slice(0, 10),
      status = String(row.status);
    if (date) counts.set(`${date}|${status}`, Number(row.count) || 0);
  });
  const statusMarkup = date =>
    statuses
      .map(([status, label]) => {
        const count = counts.get(`${date}|${status}`) || 0;
        if (!count) return "";
        const kind =
          { [TASK_STATUS.TODO]: " todo", [TASK_STATUS.IN_PROGRESS]: " progress", [TASK_STATUS.BLOCKED]: " blocked", [TASK_STATUS.REVIEW]: " review" }[
            Number(status)
          ] || "";
        return `<button class="calendar-status-count${kind}" type="button" data-calendar-date="${date}" data-calendar-status="${escapeHtml(status)}"><span>${escapeHtml(label)}</span><span>${Number(count)}</span></button>`;
      })
      .join("");
  $("calendarMonthLabel").textContent = month.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const cells = Array.from({ length: offset }, () => '<div class="calendar-blank" aria-hidden="true"></div>');
  for (let day = 1; day <= days; day++) {
    const date = localIsoDate(new Date(year, monthIndex, day)),
      buttons = statusMarkup(date),
      hasTasks = !!buttons;
    cells.push(
      `<div class="calendar-day${date === today ? " today" : ""}${date < today && hasTasks ? " past" : ""}"><span class="calendar-day-number">${day}</span>${hasTasks ? `<div class="calendar-statuses">${buttons}</div>` : ""}</div>`
    );
  }
  $("calendarGrid").innerHTML = cells.join("");
}
async function loadCalendar(force = false) {
  const requestId = ++state.calendarRequestId,
    key = `calendar|${calendarCacheKey()}`,
    cached = !force && screenGet(key);
  renderCalendar(cached || { rows: [] });
  $("calendarGrid").classList.toggle("is-loading", !cached);
  try {
    const start = new Date(state.calendarMonth.getFullYear(), state.calendarMonth.getMonth(), 1),
      end = new Date(start.getFullYear(), start.getMonth() + 1, 1),
      rows = await taskCounts(["due_date", "status"], [["status", "!=", TASK_STATUS.DONE], ["due_date", ">=", localIsoDate(start)], ["due_date", "<", localIsoDate(end)], ...(state.calendarAssignee ? [["assigned_to_id", "=", state.calendarAssignee]] : [])]);
    if (requestId !== state.calendarRequestId) return false;
    const data = { rows };
    screenSet(key, data);
    renderCalendar(data);
    return true;
  } catch (error) {
    if (requestId !== state.calendarRequestId) return false;
    toast(error.message, true);
    return false;
  } finally {
    if (requestId === state.calendarRequestId) $("calendarGrid").classList.remove("is-loading");
  }
}
async function openCalendar() {
  closeDialog("dashboardView");
  state.view = "tasks";
  openDialog("calendarView");
  await loadCalendar();
}
function closeCalendar() {
  closeDialog("calendarView");
  state.calendarRequestId++;
}
function setCalendarMonth(offset) {
  state.calendarMonth = new Date(state.calendarMonth.getFullYear(), state.calendarMonth.getMonth() + offset, 1);
  loadCalendar();
}
function openTasksForCalendar(dueDate, status) {
  FILTER_SELECTS.forEach(id => ($(id).value = ""));
  $("searchFilter").value = "";
  resetSearchField();
  if (state.calendarAssignee) $("assigneeFilter").value = state.calendarAssignee;
  const statusSelect = $("statusFilter"),
    statusValue = String(status);
  if (![...statusSelect.options].some(option => option.value === statusValue)) {
    const label = pendingStatuses().find(([id]) => String(id) === statusValue)?.[1] || `Status ${statusValue}`;
    statusSelect.add(new Option(label, statusValue));
  }
  statusSelect.value = statusValue;
  const select = $("dueDateFilter");
  select.querySelectorAll("option[data-calendar-date]").forEach(option => option.remove());
  const option = new Option(
    new Date(`${dueDate}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }),
    `exact:${dueDate}`
  );
  option.dataset.calendarDate = "true";
  select.add(option);
  select.value = option.value;
  state.filters = filterValues();
  state.search = "";
  state.page = 1;
  state.taskLayout = "kanban";
  syncFilterActions();
  closeCalendar();
  loadKanban(true);
}
function openTasksForStatusGroup(column, value, status) {
  FILTER_SELECTS.forEach(id => ($(id).value = ""));
  $("searchFilter").value = "";
  resetSearchField();
  const filterId = { priority: "priorityFilter", assigned_to_id: "assigneeFilter" }[column];
  if (filterId) $(filterId).value = String(value);
  $("statusFilter").value = String(status);
  state.filters = filterValues();
  state.search = "";
  state.taskLayout = "kanban";
  syncFilterActions();
  state.page = 1;
  showView("tasks");
}
function localIsoDate(date) {
  const year = date.getFullYear(),
    month = String(date.getMonth() + 1).padStart(2, "0"),
    day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
function shiftedLocalDate(days) {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return localIsoDate(date);
}
// the due-date choice as local days for the server (inclusive range, or set / not set)
function dueDateParams(preset) {
  const today = shiftedLocalDate(0);
  if (preset?.startsWith("exact:")) return { due_from: preset.slice(6), due_to: preset.slice(6) };
  if (preset === "none") return { due: "none" };
  if (preset === "set") return { due: "set" };
  if (preset === "overdue") return { due_to: shiftedLocalDate(-1) };
  if (preset === "past_7") return { due_from: shiftedLocalDate(-7), due_to: shiftedLocalDate(-1) };
  if (preset === "today") return { due_from: today, due_to: today };
  if (preset === "next_7") return { due_from: today, due_to: shiftedLocalDate(6) };
  if (preset === "next_30") return { due_from: today, due_to: shiftedLocalDate(29) };
  return {};
}
// the Created choice as instants for the server: the browser's local midnights, from (inclusive) and before (exclusive)
function localMidnight(days, base = new Date()) {
  const date = new Date(base);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return date;
}
function createdParams(choice) {
  const now = new Date(),
    month = new Date(now.getFullYear(), now.getMonth(), 1),
    range = (from, before) => ({ ...(from && { created_from: from.toISOString() }), ...(before && { created_before: before.toISOString() }) });
  if (choice?.startsWith("range:")) {
    const [from, to] = choice.slice(6).split("|");
    return range(from && new Date(`${from}T00:00:00`), to && localMidnight(1, new Date(`${to}T00:00:00`)));
  }
  if (choice === "today") return range(localMidnight(0));
  if (choice === "yesterday") return range(localMidnight(-1), localMidnight(0));
  if (choice === "last_7") return range(localMidnight(-6));
  if (choice === "last_30") return range(localMidnight(-29));
  if (choice === "last_90") return range(localMidnight(-89));
  if (choice === "this_month") return range(month);
  if (choice === "last_month") return range(new Date(now.getFullYear(), now.getMonth() - 1, 1), month);
  if (choice === "this_year") return range(new Date(now.getFullYear(), 0, 1));
  return {};
}
// the filter row's choices as plain params (empty ones left out); taskFilter turns them into Electron's filter list
function currentFilters(includeStatus = true, values = state.filters) {
  const params = { ...dueDateParams(values.dueDate), ...createdParams(values.created) },
    search = (values.search || "").trim().slice(0, 100);
  if (search && values.searchField === "id") params.id = search;
  else if (search) params.search = search;
  if (includeStatus && values.status) params.status = values.status;
  if (values.priority) params.priority = values.priority;
  if (values.assignee) params.assigned_to_id = values.assignee;
  if (values.tag) params.tag = values.tag;
  return params;
}
// task counts by columns from Electron's /private/object-group/task (the dashboard: assignee × status; the calendar: due date × status): [{<column>: value, ..., count}]
// ELECTRON GAP: a group read has no next page (no after): at most 1,000 groups a call, the largest first, and is_more says some were left out; past that the counts are incomplete
async function taskCounts(column, filter = []) {
  const result = await api("/private/object-group/task", { query: { group: column.join(","), filter, limit: 1000 } });
  return result.rows || [];
}
// the list's filters as Electron's filter list (["column", "operator", value]), the only place they are built: the list and the board's columns (/private/object-read/task)
// and the export (/private/object-export/task) all send it, so they always agree; one condition per filter, each on an indexed column
function taskFilter(params) {
  const filter = [];
  if (params.id && !/^\d{1,18}$/.test(params.id)) throw new Error("ID must be a whole number.");
  if (params.id) filter.push(["id", "=", params.id]);
  if (params.search) filter.push(["title", "ilike", `%${params.search}%`]);
  for (const key of ["status", "priority", "assigned_to_id"]) if (params[key]) filter.push([key, "=", params[key]]);
  if (params.tag) filter.push(["tags", "contains", [params.tag]]);
  if (params.due === "none") filter.push(["due_date", "is null"]);
  if (params.due === "set") filter.push(["due_date", "is not null"]);
  if (params.due_from) filter.push(["due_date", ">=", params.due_from]);
  if (params.due_to) filter.push(["due_date", "<=", params.due_to]);
  if (params.created_from) filter.push(["created_at", ">=", params.created_from]);
  if (params.created_before) filter.push(["created_at", "<", params.created_before]);
  return filter;
}
// the columns a list row and a kanban card show (and the ownership check needs); a task's full row (description, link, tags, updated) is read when it opens
const TASK_LIST_COLUMNS = "id,title,assigned_to_id,created_by_id,priority,status,due_date,created_at";
// one page of tasks (Electron's /private/object-read/task, newest first, after the cursor): {rows, after}; column: TASK_LIST_COLUMNS for a list, every column when left out
async function readTasks(params, { after, limit, column }) {
  const result = await api("/private/object-read/task", { query: { filter: taskFilter(params), order: "id desc", limit, ...(column ? { column } : {}), ...(after ? { after } : {}) } });
  return { rows: result.rows || [], after: result.after };
}
/* ==== export ==== */
// the file's columns: the task's own, then each person as a username (Electron's export relations), never their ids
const EXPORT_COLUMNS = "id,title,status,priority,due_date,tags,link_url,description,created_at,updated_at",
  EXPORT_PEOPLE = JSON.stringify(
    [["assigned_to_id", "assigned_to"], ["created_by_id", "created_by"], ["updated_by_id", "updated_by"]].map(([from, as]) => ({ table: "users", from, to: "id", take: "row", column: "username", as }))
  );
// the server streams the CSV (Electron's /private/object-export/task, label=true: status and priority as their words from settings.json label; people as usernames by relation): everything, or the list's filters when ticked; no count first, the dialog only says the most rows a file holds (export_limit, saved by Sync from /info; see the ELECTRON GAP in sync.js)
let exportListFilters = {},
  exportLimit = 0;
function filterLabels() {
  const labels = [];
  for (const [id, name] of [
    ["assigneeFilter", "Assignee"],
    ["statusFilter", "Status"],
    ["priorityFilter", "Priority"],
    ["tagFilter", "Tag"],
    ["dueDateFilter", "Due date"],
    ["createdFilter", "Created"]
  ]) {
    const select = $(id);
    if (select.value && !select.disabled) labels.push(`${name}: ${select.selectedOptions[0]?.textContent || select.value}`);
  }
  if (state.filters.search) labels.push(state.filters.searchField === "id" ? `ID: ${state.filters.search}` : `Title contains: ${state.filters.search}`);
  return labels;
}
function exportParams() {
  return $("exportUseFilters").checked ? { ...exportListFilters } : {};
}
// Rows: one box, 5,000 by default and editable; the chevron lists 1,000 up to Max (export_limit, saved by Sync from /info, also shown in the header); a number above the maximum becomes the maximum
const EXPORT_PRESETS = [1000, 5000, 10000, 100000],
  fmtRows = rows => rows.toLocaleString();
let exportRowsChosen = 5000;
async function showExportLimit() {
  exportLimit = Number(window.AtomSync.info(STORAGE_KEY).export_limit) || 0;
  const head = document.querySelector("#exportModal .modal-header p");
  head.dataset.base ||= head.textContent;
  head.textContent = exportLimit ? `CSV · up to ${fmtRows(exportLimit)} tasks` : head.dataset.base;
  if (!$("exportRows")) return;
  $("exportPreview").textContent = "";
  const choices = [...EXPORT_PRESETS.filter(rows => !exportLimit || rows < exportLimit), ...(exportLimit ? [exportLimit] : [])];
  $("exportRowsMenu").innerHTML = choices.map(rows => `<li><button type="button" data-rows="${rows}">${rows === exportLimit ? `Max (${fmtRows(rows)})` : fmtRows(rows)}</button></li>`).join("");
  if (exportLimit) $("exportRows").max = exportLimit;
  $("exportRows").value = exportLimit ? Math.min(exportRowsChosen, exportLimit) : exportRowsChosen;
  checkExportRows();
}
function exportRowsValid() {
  const rows = Number($("exportRows").value);
  return Number.isInteger(rows) && rows >= 1 && (!exportLimit || rows <= exportLimit);
}
function checkExportRows() {
  const valid = exportRowsValid();
  if (valid) exportRowsChosen = Number($("exportRows").value);
  $("exportStartBtn").disabled = !valid;
  document.querySelectorAll("#exportRowsMenu button").forEach(button => button.classList.toggle("active", button.dataset.rows === $("exportRows").value));
}
// leaving the box: above the maximum becomes the maximum; empty or below 1 goes back to the last good number
function exportRowsSettle() {
  const rows = Math.floor(Number($("exportRows").value));
  $("exportRows").value = !rows || rows < 1 ? exportRowsChosen : exportLimit && rows > exportLimit ? exportLimit : rows;
  checkExportRows();
}
function exportRowsEvents(form) {
  form.addEventListener("input", event => {
    if (event.target.id === "exportRows") checkExportRows();
  });
  form.addEventListener("change", event => {
    if (event.target.id === "exportRows") exportRowsSettle();
  });
  form.addEventListener("click", event => {
    const choice = event.target.closest("#exportRowsMenu button");
    if (choice) {
      $("exportRows").value = choice.dataset.rows;
      checkExportRows();
    }
    if (event.target.closest(".export-rows-toggle") && !choice) $("exportRowsMenu").classList.toggle("hidden");
    else $("exportRowsMenu")?.classList.add("hidden");
  });
}
function openTaskExport() {
  if (state.exportController) return;
  closeAccountMenu();
  exportListFilters = currentFilters();    // the status too: on the board it narrows the columns shown
  const labels = filterLabels(),
    hasFilters = Object.keys(exportListFilters).length > 0;
  $("exportUseFilters").checked = false;
  $("exportUseFilters").disabled = !hasFilters;
  $("exportScope").classList.toggle("disabled", !hasFilters);
  $("exportScopeHint").textContent = hasFilters
    ? "Ticked, only the matching tasks are exported; otherwise every task."
    : "No filters are applied on the main page, so every task is exported.";
  $("exportFilterList").innerHTML = labels.map(label => `<li>${escapeHtml(label)}</li>`).join("");
  $("exportFilterList").classList.toggle("hidden", !labels.length);
  $("exportStartBtn").textContent = "Download CSV";
  $("exportStartBtn").disabled = false;
  openDialog("exportModal");
  void showExportLimit();
}
function closeTaskExport() {
  if (state.exportController) return; // a running download keeps the dialog open
  closeDialog("exportModal");
}
async function exportTasks(event) {
  event.preventDefault();
  if ($("exportStartBtn").disabled || state.exportController || !exportRowsValid()) return;
  const controller = new AbortController();
  state.exportController = controller;
  $("exportStartBtn").disabled = true;
  $("exportStartBtn").textContent = "Preparing…";
  try {
    if (!(await keepAlive())) {
      loginExpired();
      return;
    }
    const url = new URL("/private/object-export/task", location.origin);
    Object.entries({ filter: JSON.stringify(taskFilter(exportParams())), limit: $("exportRows").value, order: $("exportOrder").value, label: "true", column: EXPORT_COLUMNS, relation: EXPORT_PEOPLE }).forEach(
      ([key, value]) => url.searchParams.set(key, value)
    );
    const saved = await AtomDownload.csv({
      url,
      token: state.token.access_token,
      filename: `pulse-tasks-${localIsoDate(new Date())}.csv`,
      large: Number($("exportRows").value) > 100000,
      signal: controller.signal,
      onProgress: bytes => ($("exportStartBtn").textContent = `Downloading… ${AtomDownload.size(bytes)}`)
    });
    if (!saved) return;
    state.exportController = null;
    closeDialog("exportModal");
    toast("CSV downloaded");
  } catch (error) {
    if (error.name !== "AbortError") $("exportPreview").textContent = error.message;
  } finally {
    if (state.exportController === controller) state.exportController = null;
    $("exportStartBtn").disabled = false;
    $("exportStartBtn").textContent = "Download CSV";
  }
}
/* ==== task list and kanban ==== */
// one page of 25 from Electron's /private/object-read/task, after the server's cursor: state.cursors[i] is the after that opens page i + 1, so Previous goes back without OFFSET
async function loadTasks() {
  state.boardDeferred = false; // any load of the list counts as the board behind a shared task
  if (state.page === 1) state.cursors = [null];
  const requestId = ++state.taskRequestId,
    filter = currentFilters(),
    after = state.cursors[state.page - 1],
    key = `tasks|${after}|${JSON.stringify(filter)}`,
    cached = screenGet(key);
  if (cached) {
    state.tasks = cached.tasks;
    state.hasNext = cached.hasNext;
    renderTasks();
  } else {
    if ($("taskList").querySelector("table")) $("taskList").classList.add("is-loading");
    else $("taskList").innerHTML = '<div class="empty">Loading…</div>';
    $("prevBtn").disabled = true;
    $("nextBtn").disabled = true;
  }
  try {
    const result = await readTasks(filter, { after, limit: PAGE_SIZE, column: TASK_LIST_COLUMNS });
    if (requestId !== state.taskRequestId) return false;
    if (!(result.rows || []).length && state.page > 1) {
      state.page--;
      return loadTasks();
    }
    state.tasks = result.rows || [];
    state.hasNext = !!result.after;
    state.cursors[state.page] = result.after;
    screenSet(key, { tasks: state.tasks, hasNext: state.hasNext });
    renderTasks();
    return true;
  } catch (error) {
    if (requestId !== state.taskRequestId) return false;
    if (cached) {
      toast(error.message, true);
      return false;
    }
    $("prevBtn").disabled = state.page === 1;
    $("nextBtn").disabled = true;
    $("taskList").innerHTML = `<div class="empty">${escapeHtml(error.message)}</div>`;
    toast(error.message, true);
    return false;
  } finally {
    if (requestId === state.taskRequestId) $("taskList").classList.remove("is-loading");
  }
}
function kanbanStatuses() {
  const entries = Object.entries(taskMapping("status")),
    done = String(doneStatusId());
  return [
    ...entries.filter(([status]) => String(status) !== done),
    ...entries.filter(([status]) => String(status) === done)
  ];
}
// the board's columns: every status, or only the one the status filter picks
function boardStatuses() {
  return kanbanStatuses().filter(([status]) => !state.filters.status || String(status) === String(state.filters.status));
}
function resetKanbanColumns() {
  state.kanbanRequestId++;
  state.kanbanColumns = new Map(
    boardStatuses().map(([status, label]) => [
      String(status),
      { status: String(status), label, items: [], page: 0, after: null, hasNext: true, loading: false, error: "", version: 0 }
    ])
  );
}
function kanbanKey(status) {
  return `kanban|${status}|${JSON.stringify(currentFilters(false))}`;
}
async function loadKanban(force = false) {
  state.boardDeferred = false;
  if (force || !state.kanbanColumns.size) {
    resetKanbanColumns();
    for (const column of state.kanbanColumns.values()) column.items = [...(screenGet(kanbanKey(column.status))?.items || [])];
  }
  renderTasks();
  const requestId = state.kanbanRequestId;
  await loadKanbanFirstPages([...state.kanbanColumns.keys()], requestId);
  return requestId === state.kanbanRequestId;
}
// the first page of several columns, one read a status sent at the same time (Electron's /private/object-read/task, each with its own after); a column's later pages come from loadKanbanColumn as it scrolls
async function loadKanbanFirstPages(statuses, requestId = state.kanbanRequestId) {
  const columns = statuses.map(status => state.kanbanColumns.get(String(status))).filter(column => column && !column.loading && column.page === 0);
  if (state.taskLayout !== "kanban" || !columns.length || requestId !== state.kanbanRequestId) return;
  const versions = new Map(columns.map(column => [column, column.version])),
    current = column => requestId === state.kanbanRequestId && versions.get(column) === column.version;
  columns.forEach(column => {
    column.loading = true;
    column.error = "";
  });
  renderTasks();
  try {
    const filters = currentFilters(false),
      result = await Promise.all(columns.map(column => readTasks({ ...filters, status: column.status }, { limit: KANBAN_PAGE_SIZE, column: TASK_LIST_COLUMNS })));
    for (const [index, column] of columns.entries()) {
      if (!current(column)) continue;
      const page = result[index];
      column.items = page.rows;
      screenSet(kanbanKey(column.status), { items: page.rows });
      column.page = 1;
      column.after = page.after;
      column.hasNext = !!page.after;
    }
  } catch (error) {
    columns.forEach(column => {
      if (current(column)) column.error = error.message;
    });
  } finally {
    columns.forEach(column => {
      if (current(column)) column.loading = false;
    });
    if (requestId === state.kanbanRequestId) renderTasks();
  }
}
async function loadKanbanColumn(status, requestId = state.kanbanRequestId) {
  const column = state.kanbanColumns.get(String(status));
  if (
    state.taskLayout !== "kanban" ||
    !column ||
    column.loading ||
    !column.hasNext ||
    requestId !== state.kanbanRequestId
  )
    return false;
  const version = column.version,
    page = column.page + 1;
  column.loading = true;
  column.error = "";
  renderTasks();
  try {
    const result = await readTasks({ ...currentFilters(false), status }, { after: page === 1 ? null : column.after, limit: KANBAN_PAGE_SIZE, column: TASK_LIST_COLUMNS });
    if (requestId !== state.kanbanRequestId || version !== column.version) return false;
    if (page === 1) {
      column.items = []; // the kept copy is replaced by the fresh first page
      screenSet(kanbanKey(status), { items: result.rows || [] });
    }
    const seen = new Set(column.items.map(task => String(task.id)));
    for (const task of result.rows || [])
      if (!seen.has(String(task.id))) {
        column.items.push(task);
        seen.add(String(task.id));
      }
    column.page = page;
    column.after = result.after;
    column.hasNext = !!result.after;
    return true;
  } catch (error) {
    if (requestId === state.kanbanRequestId && version === column.version) column.error = error.message;
    return false;
  } finally {
    if (requestId === state.kanbanRequestId && version === column.version) {
      column.loading = false;
      renderTasks();
    }
  }
}
async function refreshKanbanColumns(statuses) {
  const requestId = state.kanbanRequestId,
    unique = [...new Set(statuses.map(String))];
  for (const status of unique) {
    const column = state.kanbanColumns.get(status);
    if (!column) continue;
    column.version++;
    column.items = [];
    column.page = 0;
    column.after = null;
    column.hasNext = true;
    column.loading = false;
    column.error = "";
  }
  renderTasks();
  await loadKanbanFirstPages(unique, requestId);
}
// whether a task passes the filter row, the same conditions taskFilter sends; null when the page can't tell (a tag filter on a row read without its tags, a search with Postgres' % or _)
function taskMatchesFilters(task, params) {
  if (params.search && /[%_\\]/.test(params.search)) return null;
  if (params.tag && !Array.isArray(task.tags)) return null;
  const due = task.due_date ? String(task.due_date).slice(0, 10) : null,
    created = new Date(task.created_at).getTime();
  if (params.id && String(task.id) !== String(params.id)) return false;
  if (params.search && !String(task.title || "").toLowerCase().includes(params.search.toLowerCase())) return false;
  for (const key of ["status", "priority", "assigned_to_id"]) if (params[key] && String(task[key]) !== String(params[key])) return false;
  if (params.tag && !task.tags.includes(params.tag)) return false;
  if ((params.due === "none" && due) || (params.due === "set" && !due)) return false;
  if ((params.due_from || params.due_to) && !due) return false;
  if ((params.due_from && due < params.due_from) || (params.due_to && due > params.due_to)) return false;
  if (params.created_from && !(created >= new Date(params.created_from).getTime())) return false;
  if (params.created_before && !(created < new Date(params.created_before).getTime())) return false;
  return true;
}
// a task created, changed (task: its row now) or deleted (task: null) here, put in place on the board without reading it again: each column is newest first after an id cursor,
// so adding or taking out a card moves no other page (a card older than a column's loaded cards comes with its next page); the columns are read again only when the page can't tell
async function placeKanbanTask(id, task) {
  const key = String(id),
    holding = [...state.kanbanColumns.values()].filter(column => column.items.some(item => String(item.id) === key)),
    target = task ? state.kanbanColumns.get(String(task.status)) : null,
    match = target ? taskMatchesFilters(task, currentFilters(false)) : false;
  if (match === null || target?.loading || target?.page === 0)
    return refreshKanbanColumns([...holding.map(column => column.status), ...(target ? [target.status] : [])]);
  holding.forEach(column => (column.items = column.items.filter(item => String(item.id) !== key)));
  const last = target?.items.at(-1);
  if (match && (!target.hasNext || !last || Number(id) > Number(last.id))) {
    const index = target.items.findIndex(item => Number(item.id) < Number(id));
    target.items.splice(index < 0 ? target.items.length : index, 0, task);
  }
  renderTasks();
}
// a task created here, put first on the table's first page when it passes the filters (read again when the page can't tell); a page over PAGE_SIZE passes its last row on, and page 2 starts after the new last row (Electron's cursor for id desc: ["<id>"] as base64url without padding)
async function placeListTask(task) {
  const match = taskMatchesFilters(task, currentFilters());
  if (match === null) return loadTasks();
  if (match && state.page === 1) {
    state.tasks.unshift(task);
    if (state.tasks.length > PAGE_SIZE) {
      state.tasks.length = PAGE_SIZE;
      state.hasNext = true;
      state.cursors = [null, btoa(JSON.stringify([String(state.tasks.at(-1).id)])).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")];
    }
  }
  renderTasks();
}
// tag counts in the synced options, changed by a save or delete here instead of reading /private/object-group/task again (Sync reads them all again); the tag in use by the filter stays listed at 0
function adjustTagCounts(removed = [], added = []) {
  const options = state.options;
  if (!options || (!removed.length && !added.length)) return;
  const rows = (options.tags || []).map(row => ({ ...row, count: Number(row.count) || 0 })),
    selected = $("tagFilter").value;
  const step = (tag, by) => {
    let row = rows.find(item => item.tag === tag);
    if (!row && by > 0) rows.push((row = { tag, count: 0 }));
    if (row) row.count += by;
  };
  removed.forEach(tag => step(tag, -1));
  added.forEach(tag => step(tag, 1));
  const next = { ...options, tags: rows.filter(row => row.count > 0 || row.tag === selected).sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0)) };
  applyOptions(next);
  cacheSet(OPTIONS_RECORD, next).catch(() => {});
}
function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]
  );
}
function assigneeUsername(task) {
  const id = task.assigned_to_id,
    user = state.userById.get(String(id));
  return user ? user.name || user.username || String(id) : id ? String(id) : "-";
}
function creatorName(task) {
  const id = task.created_by_id,
    user = state.userById.get(String(id));
  return user ? user.name || user.username || String(id) : id ? String(id) : "-";
}
function taskObjectValue(key, value, task) {
  if (value == null || value === "") return "-";
  if (key === "due_date") return localDate(value);
  if (key === "created_at" || key === "updated_at") return timeAgo(value);
  if (["priority", "status"].includes(key)) return taskMapping(key)[value] || String(value);
  if (key === "assigned_to_id") return assigneeUsername(task);
  if (key === "created_by_id") return creatorName(task);
  if (key === "tags" && Array.isArray(value)) return value.length ? value.join(", ") : "-";
  return String(value);
}
// table columns in the order work happens: the task, who does it, what it is about, by when, where it stands, how old it is; each cell carries its label for the phone layout
function taskTableMarkup() {
  const priorities = taskMapping("priority"),
    statuses = taskMapping("status"),
    cell = (label, content, className = "") => `<td data-label="${label}"${className ? ` class="${className}"` : ""}>${content}</td>`;
  return `<div class="task-table-wrap"><table class="task-table"><thead><tr><th class="col-id">ID</th><th class="col-title">Title</th><th class="col-assignee">Assignee</th><th class="col-priority">Priority</th><th class="col-due">Due date</th><th class="col-status">Status</th><th class="col-age">Ageing (days)</th></tr></thead><tbody>${state.tasks
    .map(task => {
      const assignee = escapeHtml(assigneeUsername(task));
      return `<tr class="task-row${String(task.id) === state.highlightId ? " just-created" : ""}" data-id="${task.id}">${[
        cell("ID", `<span class="task-id">${task.id}</span>`),
        cell("Title", `<span>${escapeHtml(task.title)}</span>`, "title-cell"),
        cell("Assignee", `<span class="email-cell">${assignee.split("@").map(part => `<span class="nowrap">${part}</span>`).join("@<wbr>")}</span>`),
        cell("Priority", `<span class="truncate-cell${task.priority === PRIORITY_HIGH ? " priority-high" : ""}">${escapeHtml(priorities[task.priority] || "—")}</span>`),
        cell("Due date", escapeHtml(localDate(task.due_date)), isTaskOverdue(task) ? "due-overdue" : ""),
        cell("Status", `<span class="truncate-cell">${escapeHtml(statuses[task.status] || "—")}</span>`),
        cell("Ageing (days)", escapeHtml(taskAgeing(task.created_at)), `ageing-cell${isTaskOld(task) ? " age-old" : ""}`)
      ].join("")}</tr>`;
    })
    .join("")}</tbody></table></div>`;
}
const ICON_COPY = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';
const CARD_ICON_CALENDAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/></svg>';
// a card's due date in Pulse's date format (06-Nov-2026, as in the table and the task detail): red when overdue (past, not done), plain otherwise, "No due date" when empty
function cardDue(task) {
  if (!task.due_date) return { kind: "none", text: "No due date", full: "No due date" };
  const text = localDate(task.due_date);
  return isTaskOverdue(task) ? { kind: "overdue", text, full: `Overdue: ${text}` } : { kind: "set", text, full: `Due date: ${text}` };
}
function taskKanbanMarkup() {
  const priorities = taskMapping("priority");
  // every status keeps its place: a column the status filter leaves out stays as an empty, invisible slot
  return `<div class="kanban-board">${kanbanStatuses()
    .map(([status]) => {
      const column = state.kanbanColumns.get(String(status));
      if (!column) return '<section class="kanban-column kanban-column-hidden" aria-hidden="true"></section>';
      const tasks = column.items,
        count = `${tasks.length}${column.hasNext ? "+" : ""}`,
        cards = tasks
          .map(task => {
            const updating = state.updatingStatusIds.has(String(task.id)),
              assignee = assigneeUsername(task),
              due = cardDue(task);
            return `<article class="kanban-card task-row${updating ? " updating" : ""}${String(task.id) === state.highlightId ? " just-created" : ""}${updating ? "" : " movable"}" data-id="${task.id}" draggable="${updating ? "false" : "true"}" tabindex="0" role="button" aria-label="Open task ${task.id}: ${escapeHtml(task.title)}"><div class="kanban-card-title">${escapeHtml(task.title)}</div><div class="kanban-card-meta"><span class="user-avatar" data-tip="${escapeHtml(assignee)}" aria-label="Assignee: ${escapeHtml(assignee)}">${escapeHtml(initials(assignee))}</span><span class="kanban-card-priority${task.priority === PRIORITY_HIGH ? " priority-pill priority-high" : ""}">${escapeHtml(priorities[task.priority] || "No priority")}</span><span class="kanban-card-due ${due.kind}" title="${due.full}" aria-label="${due.full}">${due.text}</span><span class="kanban-card-age${isTaskOld(task) ? " age-old" : ""}" title="Age: created ${taskAgeing(task.created_at)} days ago${isTaskOld(task) ? `, open over ${AGE_OLD_DAYS / 7} weeks` : ""}">${taskAgeing(task.created_at, true)}</span></div></article>`;
          })
          .join(""),
        stateMarkup = column.error
          ? `<div class="kanban-load-state error">${escapeHtml(column.error)}</div>`
          : column.loading
            ? '<div class="kanban-load-state">Loading…</div>'
            : !tasks.length
              ? '<div class="kanban-empty">No tasks</div>'
              : column.hasNext
                ? '<div class="kanban-load-state">Scroll for more</div>'
                : "";
      return `<section class="kanban-column" data-status="${column.status}"><header class="kanban-column-head"><span>${escapeHtml(column.label)}</span><span class="kanban-count">${count}</span></header><div class="kanban-cards" data-status="${column.status}">${cards}${stateMarkup}</div></section>`;
    })
    .join("")}</div>`;
}
// the Table / Kanban icons: the current view is highlighted
function syncTaskLayoutToggle() {
  for (const [id, layout] of [["taskTableViewBtn", "table"], ["taskKanbanViewBtn", "kanban"]]) {
    const selected = state.taskLayout === layout;
    $(id).classList.toggle("active", selected);
    $(id).setAttribute("aria-pressed", String(selected));
  }
}
function renderTasks() {
  const kanban = state.taskLayout === "kanban";
  syncTaskLayoutToggle();
  $("taskPager").classList.toggle("hidden", kanban);
  if (kanban) {
    const positions = new Map(
      [...document.querySelectorAll(".kanban-cards[data-status]")].map(element => [element.dataset.status, element.scrollTop])
    );
    $("taskList").innerHTML = taskKanbanMarkup();
    requestAnimationFrame(() =>
      document.querySelectorAll(".kanban-cards[data-status]").forEach(element => {
        element.scrollTop = positions.get(element.dataset.status) || 0;
      })
    );
    return;
  }
  $("pageLabel").textContent = `Page ${state.page}`;
  $("prevBtn").disabled = state.page === 1;
  $("nextBtn").disabled = !state.hasNext;
  if (!state.tasks.length) {
    $("taskList").innerHTML = '<div class="empty">No tasks</div>';
    return;
  }
  $("taskList").innerHTML = taskTableMarkup();
}
function renderTaskTags() {
  const count = state.taskTagsDraft.length,
    help = $("taskTagsHelp");
  $("taskTagChips").innerHTML = state.taskTagsDraft
    .map(
      (tag, index) =>
        `<span class="tag-chip"><span>${escapeHtml(tag)}</span><button type="button" data-tag-index="${index}" aria-label="Remove tag ${escapeHtml(tag)}">×</button></span>`
    )
    .join("");
  help.textContent =
    count > TASK_TAG_MAX
      ? `${count} / ${TASK_TAG_MAX} · Remove ${count - TASK_TAG_MAX} tag${count - TASK_TAG_MAX === 1 ? "" : "s"}`
      : `Press Enter to add · ${count} / ${TASK_TAG_MAX}`;
  help.classList.toggle("limit", count > TASK_TAG_MAX);
}
function addTaskTag() {
  const input = $("taskTags"),
    tag = input.value.trim();
  input.value = "";
  if (!tag) return;
  if (/[|,]/.test(tag)) {
    toast("A tag can't contain | or ,", true); // Atom's filter list splits values on them, so such a tag could not be filtered
    return;
  }
  if (state.taskTagsDraft.length >= TASK_TAG_MAX) {
    toast(`Maximum ${TASK_TAG_MAX} tags`, true);
    return;
  }
  if (state.taskTagsDraft.some(value => value.toLowerCase() === tag.toLowerCase())) return;
  state.taskTagsDraft.push(tag);
  renderTaskTags();
}
function removeTaskTag(index) {
  state.taskTagsDraft.splice(index, 1);
  renderTaskTags();
  $("taskTags").focus();
}
$("taskTags").addEventListener("keydown", event => {
  if (event.key === "Enter") {
    event.preventDefault();
    addTaskTag();
  } else if (event.key === "Backspace" && !event.currentTarget.value && state.taskTagsDraft.length)
    removeTaskTag(state.taskTagsDraft.length - 1);
});
$("taskTags").addEventListener("blur", addTaskTag);
$("taskTagEditor").addEventListener("click", event => {
  const remove = event.target.closest("[data-tag-index]");
  if (remove) removeTaskTag(Number(remove.dataset.tagIndex));
  else $("taskTags").focus();
});
function openTaskModal(task = null, asDuplicate = false) {
  const editing = task && !asDuplicate;
  state.editing = editing ? task : null;
  $("taskModalTitle").textContent = editing ? "Edit task" : asDuplicate ? "Duplicate task" : "Add task";
  $("saveTaskBtn").textContent = editing ? "Save changes" : "Create task";
  $("taskModalSubtitle").textContent = editing ? `ID: ${task.id}` : "";
  $("taskModalSubtitle").classList.toggle("hidden", !editing);
  $("taskTitle").value = task?.title || "";
  $("taskPriority").value = task?.priority || PRIORITY_DEFAULT;
  $("taskAssignee").value = asDuplicate ? "" : task?.assigned_to_id || storedUser()?.id || "";
  $("taskStatus").value = task?.status || 1;
  $("taskDue").value = task?.due_date || "";
  syncDueDatePlaceholder();
  state.taskTagsDraft = Array.isArray(task?.tags) ? [...task.tags] : [];
  $("taskTags").value = "";
  renderTaskTags();
  $("taskLinkUrl").value = task?.link_url || "";
  $("taskDescription").value = task?.description || "";
  syncTitleLimit();
  syncDescriptionLimit();
  openDialog("taskModal");
  setTimeout(() => {
    const title = $("taskTitle");
    fitTaskTitle();
    title.focus({ preventScroll: true });
    title.setSelectionRange(0, 0);
  }, 0);
}
// the title box grows with its text (wrapping, never scrolling), so all 100 characters show
function fitTaskTitle() {
  const title = $("taskTitle");
  title.style.height = "auto";
  title.style.height = `${title.scrollHeight + title.offsetHeight - title.clientHeight}px`;
}
function duplicateTask() {
  if (!state.commentTask) return;
  const source = {
    ...state.commentTask,
    tags: Array.isArray(state.commentTask.tags) ? [...state.commentTask.tags] : []
  };
  closeComments();
  openTaskModal(source, true);
}
function closeTaskModal() {
  closeDialog("taskModal");
  state.editing = null;
}
function syncTitleLimit() {
  const length = $("taskTitle").value.length,
    exceeded = length > TASK_TITLE_MAX,
    help = $("taskTitleHelp"),
    message = `Title cannot exceed ${TASK_TITLE_MAX} characters`;
  help.textContent = exceeded ? message : `${length} / ${TASK_TITLE_MAX}`;
  help.classList.toggle("limit", exceeded);
  $("taskTitle").setCustomValidity(exceeded ? message : "");
  fitTaskTitle();
}
// the description's counter, as the title's; a description written before the limit shows in red and must be shortened to save
function syncDescriptionLimit() {
  const length = $("taskDescription").value.length,
    exceeded = length > TASK_DESCRIPTION_MAX,
    help = $("taskDescriptionHelp"),
    message = `Description cannot exceed ${TASK_DESCRIPTION_MAX.toLocaleString("en-US")} characters; add the details as a comment`;
  help.textContent = exceeded ? message : `${length.toLocaleString("en-US")} / ${TASK_DESCRIPTION_MAX.toLocaleString("en-US")}`;
  help.classList.toggle("limit", exceeded);
  $("taskDescription").setCustomValidity(exceeded ? message : "");
}
$("taskDescription").addEventListener("input", syncDescriptionLimit);
function syncDueDatePlaceholder() {
  $("taskDue").classList.toggle("date-empty", !$("taskDue").value);
}
function taskPayload() {
  addTaskTag();
  return {
    title: $("taskTitle").value.trim(),
    description: $("taskDescription").value.trim() || null,
    link_url: $("taskLinkUrl").value.trim() || null,
    priority: Number($("taskPriority").value || PRIORITY_DEFAULT),
    assigned_to_id: $("taskAssignee").value ? Number($("taskAssignee").value) : null,
    status: Number($("taskStatus").value || 1),
    due_date: $("taskDue").value || null,
    tags: [...state.taskTagsDraft]
  };
}
function changedTaskFields(payload, task) {
  return Object.fromEntries(
    Object.entries(payload).filter(([key, value]) =>
      Array.isArray(value) ? JSON.stringify(value) !== JSON.stringify(task[key] || []) : value !== (task[key] ?? null)
    )
  );
}
async function saveTask(event) {
  event.preventDefault();
  const payload = taskPayload(),
    editing = state.editing;
  if (!payload.title) return;
  if (payload.title.length > TASK_TITLE_MAX) {
    syncTitleLimit();
    toast(`Title cannot exceed ${TASK_TITLE_MAX} characters`, true);
    return;
  }
  if ((payload.description || "").length > TASK_DESCRIPTION_MAX) {
    syncDescriptionLimit();
    toast(`Description cannot exceed ${TASK_DESCRIPTION_MAX.toLocaleString("en-US")} characters`, true);
    return;
  }
  if (payload.tags.length > TASK_TAG_MAX) {
    renderTaskTags();
    toast(`Maximum ${TASK_TAG_MAX} tags`, true);
    return;
  }
  setBusy($("saveTaskBtn"), true, editing ? "Save changes" : "Create task");
  try {
    let createdIds = [],
      created = null;
    if (editing) {
      const ownershipColumn = taskOwnershipColumn(editing);
      if (!ownershipColumn) throw new Error(TASK_NOT_ALLOWED);
      const changes = changedTaskFields(payload, editing);
      if (!Object.keys(changes).length) {
        closeTaskModal();
        toast("No changes");
        return;
      }
      const result = await objectUpdate("task", ownershipColumn, { id: editing.id, ...changes });
      if (!wasUpdated(result, editing.id)) throw new Error("Couldn't save. Refresh and try again.");
      if (changes.tags) adjustTagCounts(editing.tags || [], changes.tags);
      Object.assign(editing, changes, { updated_at: new Date().toISOString() });
      const listed = findTaskById(editing.id);
      if (listed && listed !== editing) Object.assign(listed, changes, { updated_at: editing.updated_at });
      if (state.commentTask && String(state.commentTask.id) === String(editing.id)) {
        state.commentTask = editing;
        renderTaskDetail(editing);
      }
    } else {
      const result = await api("/my/object-create/task", { method: "POST", body: payload });
      createdIds = result?.id != null ? [result.id] : []; // a create answers {id}
      if (createdIds[0] != null) {
        const now = new Date().toISOString();
        created = { id: createdIds[0], ...payload, created_at: now, updated_at: now, created_by_id: state.profile?.id };
      }
      adjustTagCounts([], payload.tags);
    }
    invalidateTaskAggregateCaches();
    closeTaskModal();
    const createdId = created ? String(created.id) : null;
    if (createdId) state.highlightId = createdId;
    // the new or changed task put in place on the screen, no list read: the table keeps a changed row where it is (as before); a create the server didn't number reads the screen again
    if (!editing && !created) await (state.taskLayout === "kanban" ? loadKanban(true) : loadTasks());
    else if (state.taskLayout === "kanban") await placeKanbanTask(editing ? editing.id : created.id, editing || created);
    else if (created) await placeListTask(created);
    else renderTasks();
    if (createdId) showCreatedTask(createdId);
    if (editing) toast("Task updated");
    else toast(createdId ? `Task #${createdId} created` : "Task created", false, createdId ? () => openTaskById(createdId) : null);
  } catch (error) {
    toast(error.message, true);
  } finally {
    setBusy($("saveTaskBtn"), false, editing ? "Save changes" : "Create task");
  }
}
// a task just created: its card or row is tinted for a few seconds (the newest, so the top of its column) and scrolled into view
function showCreatedTask(id) {
  document.querySelector(`#taskList .task-row[data-id="${id}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  clearTimeout(showCreatedTask.timer);
  showCreatedTask.timer = setTimeout(() => {
    state.highlightId = null;
    document.querySelectorAll("#taskList .just-created").forEach(el => el.classList.remove("just-created"));
  }, CREATED_HIGHLIGHT_MS);
}
// one task with its comments, read at the same time (a shared link, the open icon of a new task's notification)
async function openTaskById(taskId) {
  const comments = readComments(taskId);
  comments.catch(() => {}); // a failure shows in the comment list, or doesn't matter when the task is missing
  const result = await readTasks({ id: taskId }, { limit: 1 }),
    task = result.rows?.[0];
  if (!task) throw new Error("Task not found.");
  await openComments(task, comments);
}
async function deleteTask(task) {
  const ownershipColumn = taskDeleteColumn(task);
  if (!ownershipColumn) {
    toast("Only the task creator or assignee can delete this task (or a user granted permission 32)", true);
    return;
  }
  if (
    !(await confirmAction(
      "Delete task?",
      "Its comments are deleted too. This can't be undone.",
      "Delete",
      true,
      [],
      `ID: ${task.id}`
    ))
  )
    return;
  try {
    const result = await objectDelete("task", ownershipColumn, [task.id]); // its comments go with it: the database deletes them (task_comment's parent in schema.json)
    if (deletedCount(result) !== 1) throw new Error("Couldn't delete. Refresh and try again.");
    if (Array.isArray(task.tags)) adjustTagCounts(task.tags, []); // a row from the list or board has no tags: Sync counts them again
    invalidateTaskAggregateCaches();
    state.tasks = state.tasks.filter(item => String(item.id) !== String(task.id));
    for (const column of state.kanbanColumns.values())
      column.items = column.items.filter(item => String(item.id) !== String(task.id));
    if (state.commentTask && String(state.commentTask.id) === String(task.id)) closeComments();
    renderTasks();
    toast("Task deleted");
  } catch (error) {
    toast(error.message, true);
  }
}
function safeExternalUrl(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}
function taskLinkMarkup(value) {
  const url = safeExternalUrl(value);
  return url
    ? `<div class="task-link-actions"><a class="external-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" aria-label="Open task link in a new tab"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 5h5v5M19 5l-9 9"/><path d="M19 13v6H5V5h6"/></svg></a><button class="external-link copy-task-link" type="button" data-link="${escapeHtml(url)}" aria-label="Copy task link"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg></button></div>`
    : "-";
}
async function copyTaskLink(url) {
  try {
    await navigator.clipboard.writeText(url);
    toast("Link copied");
  } catch {
    toast("Couldn't copy the link", true);
  }
}
function sharedTaskUrl(taskId) {
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set("task_id", String(taskId));
  return url.href;
}
async function shareTask() {
  if (!state.commentTask) return;
  try {
    await navigator.clipboard.writeText(sharedTaskUrl(state.commentTask.id));
    toast("Task link copied");
  } catch {
    toast("Could not copy task link", true);
  }
}
function sharedTaskId() {
  const taskId = new URL(location.href).searchParams.get("task_id");
  return /^\d+$/.test(taskId || "") ? taskId : "";
}
// the board behind a shared task: loaded once the task is closed, or at once if the task can't be opened
function loadDeferredBoard() {
  if (!state.boardDeferred) return;
  state.boardDeferred = false;
  showView("tasks");
}
async function openSharedTask() {
  const taskId = sharedTaskId();
  if (!taskId) return;
  try {
    await openTaskById(taskId);
  } catch (error) {
    toast(error.message, true);
    const url = new URL(location.href);
    url.searchParams.delete("task_id");
    history.replaceState(null, "", url);
    loadDeferredBoard();
  }
}
async function copyComment(comment) {
  try {
    await navigator.clipboard.writeText(comment.description || "");
    toast("Comment copied");
  } catch {
    toast("Could not copy comment", true);
  }
}
function renderTaskDetail(task) {
  // the task id under the header's title, with its copy button (the details below start at Status)
  $("commentSub").innerHTML = `<span class="detail-id"><span>ID ${escapeHtml(task.id)}</span><button id="copyTaskIdBtn" class="comment-action" type="button" aria-label="Copy task ID" title="Copy task ID">${ICON_COPY}</button></span>`;
  const fields = [
    // most used first: what is changed in place (where it stands, by when, who has it, how urgent), then context, then history
    ["Status", "status"],
    ["Due date", "due_date"],
    ["Assignee", "assigned_to_id"],
    ["Priority", "priority"],
    ["Tags", "tags"],
    ["Link", "link_url"],
    ["Creator", "created_by_id"],
    ["Created at", "created_at"],
    ["Updated at", "updated_at"]
  ];
  const cell = key =>
      key === "link_url"
        ? taskLinkMarkup(task[key])
        : key === "updated_at"
        ? `<span id="detailUpdatedAt">${escapeHtml(taskObjectValue(key, task[key], task))}</span>`
        : key === "assigned_to_id"
        ? `<select data-searchable id="detailAssigneeSelect" class="input detail-status-select" aria-label="Assignee">${(state.users.some(user => String(user.id) === String(task.assigned_to_id)) ? state.users : [{ id: task.assigned_to_id, username: userName(task.assigned_to_id) }, ...state.users])
          .map(user => `<option value="${escapeHtml(user.id)}"${String(user.id) === String(task.assigned_to_id) ? " selected" : ""}>${escapeHtml(user.name || user.username || `User ${user.id}`)}</option>`)
          .join("")}</select>`
        : key === "priority"
        ? `<select id="detailPrioritySelect" class="input detail-status-select${task.priority === PRIORITY_HIGH ? " priority-high" : ""}" aria-label="Priority">${Object.entries(taskMapping("priority"))
          .map(([id, label]) => `<option value="${escapeHtml(id)}"${String(id) === String(task.priority) ? " selected" : ""}>${escapeHtml(label)}</option>`)
          .join("")}</select>`
        : key === "status"
            ? `<select id="detailStatusSelect" class="input detail-status-select status-tint" data-status="${escapeHtml(task.status)}" aria-label="Status">${Object.entries(taskMapping("status"))
              .map(([id, label]) => `<option value="${escapeHtml(id)}"${String(id) === String(task.status) ? " selected" : ""}>${escapeHtml(label)}</option>`)
              .join("")}</select>`
          : key === "due_date"
            ? `<span class="detail-due"><button id="detailDueBtn" class="input detail-due-btn${isTaskOverdue(task) ? " due-overdue" : ""}" type="button" aria-label="Change due date"${isTaskOverdue(task) ? ' title="Overdue"' : ""}>${CARD_ICON_CALENDAR}<span>${task.due_date ? escapeHtml(localDate(task.due_date)) : "No due date"}</span></button><input id="detailDueInput" class="detail-due-input" type="date" value="${escapeHtml(task.due_date || "")}" tabindex="-1" aria-hidden="true" /></span>`
            : escapeHtml(taskObjectValue(key, task[key], task));
  $("taskDetail").innerHTML =
    `<section class="detail-card"><table class="profile-table task-meta-table"><tbody>${fields.map(([label, key]) => `<tr><th>${label}</th><td>${cell(key)}</td></tr>`).join("")}</tbody></table></section><section class="detail-card task-copy-card"><div class="detail-title-text">${escapeHtml(taskObjectValue("title", task.title, task))}</div><div class="detail-description-text">${task.description ? commentDescriptionMarkup(task.description) : "-"}</div></section>`;
}
// the due date in the task detail, for its creator or assignee: saved on change (empty clears it), like the status.
// The date input and its button stay in place (only the label and the overdue red change): rebuilding or disabling the input while the browser's date picker is attached to it left the next picker unable to save
function showDetailDue(task) {
  const button = $("detailDueBtn"),
    overdue = isTaskOverdue(task);
  if (!button) return;
  button.classList.toggle("due-overdue", overdue);
  if (overdue) button.title = "Overdue";
  else button.removeAttribute("title");
  button.querySelector("span").textContent = task.due_date ? localDate(task.due_date) : "No due date";
}
async function updateDetailDue(input) {
  const task = state.commentTask,
    ownershipColumn = taskOwnershipColumn(task),
    previous = task?.due_date || null,
    next = input.value || null;
  if (!task || !ownershipColumn || previous === next || state.dueSaving) return;
  state.dueSaving = true;
  try {
    const result = await objectUpdate("task", ownershipColumn, { id: task.id, due_date: next });
    if (!wasUpdated(result, task.id)) throw new Error("Couldn't change the due date. Refresh and try again.");
    task.due_date = next;
    task.updated_at = new Date().toISOString();
    const listed = findTaskById(task.id);
    if (listed) Object.assign(listed, { due_date: next, updated_at: task.updated_at });
    showDetailDue(task);
    if ($("detailUpdatedAt")) $("detailUpdatedAt").textContent = timeAgo(task.updated_at);
    invalidateTaskAggregateCaches();
    if (state.taskLayout === "kanban") await placeKanbanTask(task.id, task);
    else renderTasks();
    toast(next ? "Due date updated" : "Due date cleared");
  } catch (error) {
    input.value = previous || "";
    toast(error.message, true);
  } finally {
    state.dueSaving = false;
    if (input.isConnected && input.value !== (task.due_date || "")) updateDetailDue(input); // a date picked while the last one was saving
  }
}
// the status, priority or assignee in the task detail, for its creator or assignee: saved on change (an assignee who hands the task on can no longer change it, unless they created it)
async function updateDetailChoice(select, column) {
  const task = state.commentTask,
    ownershipColumn = taskOwnershipColumn(task),
    previous = task?.[column],
    next = Number(select.value),
    label = { status: "status", priority: "priority", assigned_to_id: "assignee" }[column];
  if (!task || Number(previous) === next) return;
  select.disabled = true;
  try {
    if (!ownershipColumn) throw new Error(TASK_NOT_ALLOWED);
    const result = await objectUpdate("task", ownershipColumn, { id: task.id, [column]: next });
    if (!wasUpdated(result, task.id)) throw new Error(`Couldn't change the ${label}. Refresh and try again.`);
    task[column] = next;
    task.updated_at = new Date().toISOString();
    const listed = findTaskById(task.id);
    if (listed) Object.assign(listed, { [column]: next, updated_at: task.updated_at });
    renderTaskDetail(task); // the due date's red depends on the status (Done is never overdue)
    invalidateTaskAggregateCaches();
    if (state.taskLayout === "kanban") await placeKanbanTask(task.id, task);
    else renderTasks();
    toast(`${label[0].toUpperCase()}${label.slice(1)} updated`);
  } catch (error) {
    select.value = String(previous ?? "");
    if (column === "status") select.dataset.status = String(previous);
    else select.classList.toggle("priority-high", Number(previous) === PRIORITY_HIGH);
    toast(error.message, true);
  } finally {
    if (select.isConnected) select.disabled = false;
  }
}
$("taskDetail").addEventListener("change", event => {
  if (event.target.id === "detailDueInput") updateDetailDue(event.target);
  if (event.target.id === "detailStatusSelect") {
    event.target.dataset.status = event.target.value;
    updateDetailChoice(event.target, "status");
  }
  if (event.target.id === "detailAssigneeSelect") updateDetailChoice(event.target, "assigned_to_id");
  if (event.target.id === "detailPrioritySelect") {
    event.target.classList.toggle("priority-high", Number(event.target.value) === PRIORITY_HIGH);
    updateDetailChoice(event.target, "priority");
  }
});
async function openComments(task, prefetchedComments = null) {
  state.commentTask = task;
  renderTaskDetail(task);
  openDialog("commentDrawer");
  $("commentInput").focus();
  await loadComments(false, prefetchedComments);
}
async function refreshTaskDetail() {
  if (!state.commentTask) return;
  const button = $("refreshTaskDetailBtn");
  button.disabled = true;
  try {
    const result = await readTasks({ id: state.commentTask.id }, { limit: 1 }),
      task = result.rows?.[0];
    if (!task) throw new Error("Task not found.");
    state.commentTask = task;
    const index = state.tasks.findIndex(item => String(item.id) === String(task.id));
    if (index >= 0) state.tasks[index] = task;
    for (const column of state.kanbanColumns.values()) {
      const kanbanIndex = column.items.findIndex(item => String(item.id) === String(task.id));
      if (kanbanIndex >= 0) column.items[kanbanIndex] = task;
    }
    renderTaskDetail(task);
    renderTasks();
    await loadComments();
    toast("Task detail refreshed");
  } catch (error) {
    toast(error.message, true);
  } finally {
    button.disabled = false;
  }
}
function closeComments() {
  closeDialog("commentDrawer");
  state.commentRequestId++;
  state.commentTask = null;
  state.comments = [];
  closeCommentEdit();
  const url = new URL(location.href);
  if (url.searchParams.has("task_id")) {
    url.searchParams.delete("task_id");
    history.replaceState(null, "", url);
  }
  loadDeferredBoard();
}
// comments, newest first, 50 at a time after Electron's cursor (after); "Show older comments" while the server returns one
const COMMENT_PAGE_SIZE = 50;
// initials from a username: the account avatar, and here the badge on Kanban cards and comments (full username on hover): the words before an @ ("jane.doe@…" → JD, "Ravi Kumar" → RK); one word gives its first two letters
function initials(name) {
  const words = String(name).split("@")[0].split(/[\s._-]+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || "?").slice(0, 2)).toUpperCase();
}
function localDateTime(value) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? `${localDate(value)} ${date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : "-";
}
// comment card: author initials (full username on hover), time ago (exact time on hover)
function commentMarkup(comment) {
  const author = escapeHtml(userName(comment.created_by_id));
  return `<div class="comment" data-id="${comment.id}"><div class="comment-top"><span class="user-avatar" data-tip="${author}" aria-label="${author}">${escapeHtml(initials(userName(comment.created_by_id)))}</span><span class="comment-time" title="${escapeHtml(localDateTime(comment.created_at))}">${escapeHtml(timeAgo(comment.created_at))}</span><div class="comment-actions"><button class="comment-action copy-comment" type="button" aria-label="Copy comment"><svg viewBox="0 0 24 24"><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg></button><button class="comment-action edit-comment" type="button" aria-label="Edit comment"><svg viewBox="0 0 24 24"><path d="m4 20 4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z"/><path d="m14 7 3 3"/></svg></button><button class="comment-action delete-comment" type="button" aria-label="Delete comment"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/></svg></button></div></div>${commentDescriptionMarkup(comment.description)}</div>`;
}
function readComments(taskId, after = null) {
  return api("/private/object-read/task_comment", {
    query: { filter: [["task_id", "=", taskId]], order: "id desc", limit: COMMENT_PAGE_SIZE, ...(after ? { after } : {}) }
  });
}
// prefetched: the first page already requested (a shared link reads the task and its comments at the same time)
async function loadComments(older = false, prefetched = null) {
  if (!state.commentTask) return;
  const taskId = state.commentTask.id,
    requestId = ++state.commentRequestId;
  if (!older) $("commentList").innerHTML = '<div class="empty">Loading…</div>';
  try {
    const result = await (prefetched || readComments(taskId, older ? state.commentsAfter : null));
    if (requestId !== state.commentRequestId || String(state.commentTask?.id) !== String(taskId)) return;
    state.comments = [...(older ? state.comments : []), ...(result.rows || [])];
    state.commentsAfter = result.after;
    renderComments();
    if (!older) $("commentList").scrollTop = 0;
  } catch (error) {
    if (requestId !== state.commentRequestId) return;
    if (older) toast(error.message, true);
    else $("commentList").innerHTML = `<div class="empty">${escapeHtml(error.message)}</div>`;
  }
}
function renderComments() {
  $("commentList").innerHTML = state.comments.length
    ? state.comments.map(commentMarkup).join("") + (state.commentsAfter ? '<button class="btn secondary comments-older" type="button">Show older comments</button>' : "")
    : '<div class="comments-empty">No comments</div>';
}
$("commentList").addEventListener("click", event => {
  if (event.target.closest(".comments-older")) loadComments(true);
});
// Markdown in comments and the task description (no library): the text is escaped first, then a small set is drawn: headings, lists (nested, numbered, [ ] / [x] task boxes), quotes, tables, ``` code blocks, ---, **bold**, *italic*, ~~strike~~, `code`, [text](url) and bare links (http and https only). Plain text shows as typed; JSON or SQL on its own shows as code
const MD_HOLD = /\u0000(\d+)\u0000/g;
function markdownEmphasis(html) {
  return html
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, "$1<strong>$2</strong>")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>")
    .replace(/(^|[^\w*])\*(?=[^\s*])([^*]*?[^\s*])\*(?![\w*])/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?=[^\s_])([^_]*?[^\s_])_(?!\w)/g, "$1<em>$2</em>");
}
// one line or paragraph: code spans and links are held aside (so nothing inside them is changed), the rest escaped, then emphasis; line breaks stay
function markdownInline(value) {
  const held = [],
    hold = html => `\u0000${held.push(html) - 1}\u0000`,
    anchor = (label, url) => hold(`<a class="comment-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`),
    restore = html => html.replace(MD_HOLD, (_, index) => restore(held[index]));
  const text = String(value)
    .replace(/\u0000/g, "")
    .replace(/`([^`\n]+)`/g, (_, code) => hold(`<code class="md-code">${escapeHtml(code)}</code>`))
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/gi, (all, label, raw) => {
      const url = safeExternalUrl(raw);
      return url ? anchor(markdownEmphasis(escapeHtml(label)), url) : all;
    })
    .replace(/https?:\/\/[^\s<>\u0000]+/gi, raw => {
      // a sentence's last mark is not part of the link (nor a closing bracket the link didn't open)
      const trail = raw.match(raw.includes("(") ? /[.,;:!?]+$/ : /[.,;:!?)]+$/)?.[0] || "",
        core = raw.slice(0, raw.length - trail.length),
        url = safeExternalUrl(core);
      return (url ? anchor(escapeHtml(core), url) : hold(escapeHtml(core))) + trail;
    });
  return restore(markdownEmphasis(escapeHtml(text))).replace(/\n/g, "<br>");
}
const MD_FENCE = /^\s*```\s*([\w+#.-]*)\s*$/,
  MD_HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/,
  MD_RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/,
  MD_QUOTE = /^\s{0,3}>\s?/,
  MD_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/,
  MD_TABLE_ROW = /^\s*\|.*\|\s*$/,
  MD_TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
function markdownCells(line) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());
}
function markdownStartsBlock(lines, index) {
  const line = lines[index];
  return MD_FENCE.test(line) || MD_HEADING.test(line) || MD_RULE.test(line) || MD_QUOTE.test(line) || MD_ITEM.test(line) || (MD_TABLE_ROW.test(line) && MD_TABLE_RULE.test(lines[index + 1] || ""));
}
// list items (indent, numbered or not, text) into nested lists: a deeper item opens a list inside the item before it
function markdownList(entries) {
  let i = 0;
  const build = level => {
    const first = entries[i],
      tag = first.ordered ? "ol" : "ul";
    let html = `<${tag}${first.ordered && first.start !== 1 ? ` start="${first.start}"` : ""}>`,
      open = false;
    while (i < entries.length && entries[i].indent >= level) {
      const entry = entries[i];
      if (entry.indent === level && entry.ordered !== first.ordered) break; // a bullet list after a numbered one (or the other way) is a list of its own
      if (entry.indent > level && open) {
        html += build(entry.indent);
        continue;
      }
      if (open) html += "</li>";
      const task = entry.text.match(/^\[([ xX])\]\s+([\s\S]*)$/);
      html += task
        ? `<li class="md-task"><input type="checkbox" disabled${task[1] === " " ? "" : " checked"} aria-label="${task[1] === " " ? "Open" : "Done"}" />${markdownInline(task[2])}`
        : `<li>${markdownInline(entry.text)}`;
      open = true;
      i++;
    }
    return html + (open ? "</li>" : "") + `</${tag}>`;
  };
  let html = "";
  while (i < entries.length) html += build(entries[i].indent);
  return html;
}
function markdownBlocks(value) {
  const lines = String(value).replace(/\r\n?/g, "\n").split("\n");
  let html = "",
    i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = line.match(MD_FENCE);
    if (fence) {
      const code = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++]);
      i++;
      html += `<pre class="comment-code"><span class="comment-code-label">${escapeHtml(fence[1] || "code")}</span>${escapeHtml(code.join("\n"))}</pre>`;
      continue;
    }
    const heading = line.match(MD_HEADING);
    if (heading) {
      html += `<h${heading[1].length} class="md-heading">${markdownInline(heading[2])}</h${heading[1].length}>`;
      i++;
      continue;
    }
    if (MD_RULE.test(line)) {
      html += "<hr />";
      i++;
      continue;
    }
    if (MD_QUOTE.test(line)) {
      const quote = [];
      while (i < lines.length && MD_QUOTE.test(lines[i])) quote.push(lines[i++].replace(MD_QUOTE, ""));
      html += `<blockquote>${markdownBlocks(quote.join("\n"))}</blockquote>`;
      continue;
    }
    if (MD_TABLE_ROW.test(line) && MD_TABLE_RULE.test(lines[i + 1] || "")) {
      const head = markdownCells(line),
        align = markdownCells(lines[i + 1]).map(rule => (/^:-+:$/.test(rule) ? "center" : /-:$/.test(rule) ? "right" : "")),
        cell = (tag, text, index) => `<${tag}${align[index] ? ` style="text-align:${align[index]}"` : ""}>${markdownInline(text)}</${tag}>`,
        rows = [];
      i += 2;
      while (i < lines.length && MD_TABLE_ROW.test(lines[i])) rows.push(markdownCells(lines[i++]));
      html += `<div class="md-table-wrap"><table class="md-table"><thead><tr>${head.map((text, index) => cell("th", text, index)).join("")}</tr></thead><tbody>${rows
        .map(row => `<tr>${head.map((_, index) => cell("td", row[index] || "", index)).join("")}</tr>`)
        .join("")}</tbody></table></div>`;
      continue;
    }
    if (MD_ITEM.test(line)) {
      const entries = [];
      // items, their indented continuation lines, and blank lines between items
      while (i < lines.length) {
        const item = lines[i].match(MD_ITEM);
        if (item) {
          const marker = item[2];
          entries.push({ indent: item[1].replace(/\t/g, "  ").length, ordered: /\d/.test(marker), start: parseInt(marker, 10) || 1, text: item[3] });
          i++;
        } else if (lines[i].trim() && /^\s/.test(lines[i]) && entries.length) entries[entries.length - 1].text += `\n${lines[i++].trim()}`;
        else if (!lines[i].trim() && MD_ITEM.test(lines[i + 1] || "")) i++;
        else break;
      }
      html += markdownList(entries);
      continue;
    }
    const paragraph = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !markdownStartsBlock(lines, i)) paragraph.push(lines[i++]);
    html += `<p>${markdownInline(paragraph.join("\n"))}</p>`;
  }
  return html;
}
function commentDescriptionMarkup(value) {
  const text = String(value ?? "").trim();
  if (/^[\[{]/.test(text)) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object")
        return `<pre class="comment-code"><span class="comment-code-label">JSON</span>${escapeHtml(JSON.stringify(parsed, null, 2))}</pre>`;
    } catch {}
  }
  return `<div class="comment-content md">${markdownBlocks(text)}</div>`;
}
async function addComment(event) {
  event.preventDefault();
  const description = $("commentInput").value.trim();
  if (!description || !state.commentTask) return;
  setBusy($("commentBtn"), true, "Send");
  try {
    const task = state.commentTask,
      created = await api("/my/object-create/task_comment", {
        method: "POST",
        body: { task_id: task.id, description }
      }),
      ids = created?.id != null ? [created.id] : []; // a create answers {id}
    $("commentInput").value = "";
    fitCommentInput();
    // the new comment put first in place (comments are newest first after an id cursor, so older pages stay right); others' new comments come with Refresh
    if (Array.isArray(ids) && ids[0] != null && state.commentTask === task) {
      state.commentRequestId++;
      state.comments.unshift({ id: ids[0], task_id: task.id, description, created_by_id: state.profile?.id, created_at: new Date().toISOString() });
      renderComments();
      $("commentList").scrollTop = 0;
    } else await loadComments();
    toast("Comment added");
  } catch (error) {
    toast(error.message, true);
  } finally {
    setBusy($("commentBtn"), false, "Send");
  }
}
function openCommentEdit(comment) {
  if (!commentColumn(comment, PERMISSION_UPDATE)) {
    toast("Only the comment creator can edit this comment (or a user granted permission 30)", true);
    return;
  }
  state.editingComment = comment;
  $("commentEditTitle").textContent = "Edit comment";
  $("commentEditSubtitle").textContent = `ID: ${comment.id}`;
  $("commentEditInput").value = comment.description || "";
  openDialog("commentEditModal");
  setTimeout(() => $("commentEditInput").focus(), 0);
}
function closeCommentEdit() {
  closeDialog("commentEditModal");
  state.editingComment = null;
}
async function updateComment(event) {
  event.preventDefault();
  const comment = state.editingComment,
    description = $("commentEditInput").value.trim();
  if (!comment || !description) return;
  const column = commentColumn(comment, PERMISSION_UPDATE);
  if (!column) {
    toast("Only the comment creator can edit this comment (or a user granted permission 30)", true);
    return;
  }
  if (description === comment.description) {
    closeCommentEdit();
    toast("No changes");
    return;
  }
  setBusy($("saveCommentEditBtn"), true, "Save changes");
  try {
    const result = await objectUpdate("task_comment", column, { id: comment.id, description });
    if (!wasUpdated(result, comment.id)) throw new Error("Couldn't save. Refresh and try again.");
    closeCommentEdit();
    comment.description = description;
    renderComments();
    toast("Comment updated");
  } catch (error) {
    toast(error.message, true);
  } finally {
    setBusy($("saveCommentEditBtn"), false, "Save changes");
  }
}
async function deleteComment(comment) {
  const column = commentColumn(comment, PERMISSION_DELETE);
  if (!column) {
    toast("Only the comment creator can delete this comment (or a user granted permission 32)", true);
    return;
  }
  if (!(await confirmAction("Delete comment?", "This can't be undone.", "Delete", true, [], `ID: ${comment.id}`))) return;
  try {
    const result = await objectDelete("task_comment", column, [comment.id]);
    if (deletedCount(result) !== 1) throw new Error("Couldn't delete. Refresh and try again.");
    state.comments = state.comments.filter(item => item !== comment);
    renderComments();
    toast("Comment deleted");
  } catch (error) {
    toast(error.message, true);
  }
}

$("passwordToggle").addEventListener("click", () => {
  const visible = $("password").type === "text";
  $("password").type = visible ? "password" : "text";
  $("passwordToggle").setAttribute("aria-pressed", String(!visible));
  $("passwordToggle").setAttribute("aria-label", visible ? "Show password" : "Hide password");
  $("passwordToggle").querySelector(".password-show-icon").classList.toggle("hidden", !visible);
  $("passwordToggle").querySelector(".password-hide-icon").classList.toggle("hidden", visible);
});
// who the login is for: the role's number, which is what is stored, then its word from /info in brackets (the number alone until it is read)
const loginRoleShow = word => { document.getElementById("loginRole").textContent = `For role ${PULSE_ROLE}${word ? ` (${word})` : ""} accounts` };
loginRoleShow(window.AtomSync.info(STORAGE_KEY).label?.users?.role?.[PULSE_ROLE]);
// /info, read on every open: the role's word for the login page, and the Electron version for the header
fetch("/info").then(r => r.json()).then(info => {
  loginRoleShow(info?.message?.label?.users?.role?.[PULSE_ROLE]);
  if (info?.message?.version) $("electronVersion").textContent = `v${info.message.version}`;
}).catch(() => {});
$("loginForm").addEventListener("submit", async event => {
  event.preventDefault();
  setBusy($("loginBtn"), true, "Login");
  try {
    const token = await api("/login", {
      method: "POST",
      auth: false,
      body: { role: Number($("role").value), username: $("username").value.trim(), password: $("password").value }
    });
    state.token = token;
    writeStorage(TOKEN_KEY, token);
    await startApp(true);
  } catch (error) {
    if (!error.blocked) toast(error.message, true);
  } finally {
    setBusy($("loginBtn"), false, "Login");
  }
});
// the logo: a plain click opens the task list in place (Ctrl/Cmd/middle click keeps the link's new tab)
$("brandHome").addEventListener("click", event => {
  if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (state.view !== "tasks") showView("tasks");
  window.scrollTo({ top: 0 });
});
$("calendarBtn").addEventListener("click", openCalendar);
$("closeCalendarBtn").addEventListener("click", closeCalendar);
$("calendarRefreshBtn").addEventListener("click", async () => {
  const button = $("calendarRefreshBtn");
  button.disabled = true;
  try {
    if (await loadCalendar(true)) toast("Calendar refreshed");
  } finally {
    button.disabled = false;
  }
});
$("calendarPrevBtn").addEventListener("click", () => setCalendarMonth(-1));
$("calendarNextBtn").addEventListener("click", () => setCalendarMonth(1));
$("calendarAssignee").addEventListener("change", event => {
  state.calendarAssignee = event.target.value;
  loadCalendar();
});
$("calendarGrid").addEventListener("click", event => {
  const count = event.target.closest(".calendar-status-count");
  if (count) openTasksForCalendar(count.dataset.calendarDate, count.dataset.calendarStatus);
});
$("calendarView").addEventListener("click", event => {
  if (event.target === $("calendarView")) closeCalendar();
});
$("dashboardBtn").addEventListener("click", () => {
  closeCalendar();
  showView("dashboard");
});
$("closeDashboardBtn").addEventListener("click", closeDashboard);
$("dashboardView").addEventListener("click", event => {
  const cell = event.target.closest(".status-matrix-cell");
  if (cell) openTasksForStatusGroup(cell.dataset.column, cell.dataset.value, cell.dataset.status);
  else if (event.target === $("dashboardView")) closeDashboard();
});
$("dashboardRefreshBtn").addEventListener("click", async () => {
  const button = $("dashboardRefreshBtn");
  button.disabled = true;
  try {
    if (await loadDashboard(true)) toast("Dashboard refreshed");
  } finally {
    button.disabled = false;
  }
});
// More (the header's one menu beside Add task): Dashboard, Calendar, Export tasks, Users
function closeActionsMenu() {
  $("actionsMenu").classList.add("hidden");
  $("actionsBtn").setAttribute("aria-expanded", "false");
}
$("actionsBtn").addEventListener("click", () => {
  closeAccountMenu();
  const isOpen = $("actionsMenu").classList.toggle("hidden") === false;
  $("actionsBtn").setAttribute("aria-expanded", String(isOpen));
  if (isOpen) $("actionsMenu").querySelector(".account-menu-item")?.focus();
});
$("accountBtn").addEventListener("click", () => {
  closeActionsMenu();
  const isOpen = $("accountMenu").classList.toggle("hidden") === false;
  $("accountBtn").setAttribute("aria-expanded", String(isOpen));
});
$("profileBtn").addEventListener("click", openMyProfile);
$("closeAccountDialog").addEventListener("click", closeAccountDialog);
$("confirmCloseBtn").addEventListener("click", () => closeConfirm(false));
$("confirmCancelBtn").addEventListener("click", () => closeConfirm(false));
$("confirmOkBtn").addEventListener("click", () => closeConfirm(true));
$("confirmTable").addEventListener("click", event => {
  const button = event.target.closest(".api-path-button");
  if (!button) return;
  const expanded = button.classList.toggle("expanded");
  button.setAttribute("aria-expanded", String(expanded));
});
$("confirmModal").addEventListener("click", event => {
  if (event.target === $("confirmModal")) closeConfirm(false);
});
// Logout asks first: "Logout?", "Are you sure you want to logout?", Cancel / Logout (the account dialog)
$("logoutBtn").addEventListener("click", () => {
  openAccountDialog("Logout?", "", '<p class="confirm-text">Are you sure you want to logout?</p>', '<button id="cancelSignOutBtn" type="button">Cancel</button><button id="confirmSignOutBtn" class="primary" type="button">Logout</button>');
  $("cancelSignOutBtn").addEventListener("click", closeAccountDialog);
  $("confirmSignOutBtn").addEventListener("click", () => {
    closeAccountDialog();
    logout(false);
  });
});
/* ==== sync ==== */
// sync.js renews the token and the user in localStorage, then refresh() downloads the options again into IndexedDB and reloads the open screen
async function syncRefresh() {
  const token = storedToken(),
    user = storedUser();
  if (token && state.token) Object.assign(state.token, token);
  if (user) applyProfile(user);
  invalidateTaskAggregateCaches();
  await Promise.all([
    loadOptions(true),
    $("dashboardView").open
      ? loadDashboard(true)
      : $("calendarView").open
        ? loadCalendar(true)
        : state.taskLayout === "kanban"
          ? loadKanban(true)
          : loadTasks()
  ]);
  if (state.taskLayout !== "kanban") renderTasks();
}
const syncOptions = {
  key: STORAGE_KEY,
  databases: [DB_NAME],
  autoRefreshMs: CACHE_TTL_MS,
  refresh: syncRefresh,
  onLoginExpired: loginExpired
};
// auto sync: when synced_at is CACHE_TTL_MS old, checked every minute and when the tab comes back into view
let autoSyncRunning = false;
function autoSync() {
  if (!state.profile || autoSyncRunning || !window.AtomSync.due(syncOptions)) return;
  autoSyncRunning = true;
  window.AtomSync.run(syncOptions)
    .catch(error => {
      if (error.expired) loginExpired(error);
      else toast("Sync failed, will retry", true);
    })
    .finally(() => (autoSyncRunning = false));
}
$("settings").addEventListener("click", () => {
  closeAccountMenu();
  window.AtomSettings.open();
});
$("sync").addEventListener("click", () => {
  closeAccountMenu();
  window.AtomSync.open(syncOptions);
});
$("newTaskBtn").addEventListener("click", () => openTaskModal());
$("taskTitle").addEventListener("input", () => {
  const title = $("taskTitle");
  if (/[\r\n]/.test(title.value)) {
    const caret = title.selectionStart;
    title.value = title.value.replace(/\r?\n|\r/g, " "); // a pasted line break becomes a space: a title is one line
    title.setSelectionRange(caret, caret);
  }
  syncTitleLimit();
});
// Enter saves the task, as it did in the one-line box
$("taskTitle").addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    $("taskForm").requestSubmit();
  }
});
$("taskForm").addEventListener("submit", saveTask);
$("closeTaskModalBtn").addEventListener("click", closeTaskModal);
$("cancelTaskBtn").addEventListener("click", closeTaskModal);
$("shareTaskDetailBtn").addEventListener("click", shareTask);
$("duplicateTaskDetailBtn").addEventListener("click", duplicateTask);
$("refreshTaskDetailBtn").addEventListener("click", refreshTaskDetail);
$("editTaskDetailBtn").addEventListener("click", () => {
  if (state.commentTask) taskOwnershipColumn(state.commentTask) ? openTaskModal(state.commentTask) : toast(TASK_NOT_ALLOWED, true);
});
$("deleteTaskDetailBtn").addEventListener("click", () => {
  if (state.commentTask) deleteTask(state.commentTask);
});
$("closeComments").addEventListener("click", closeComments);
$("commentForm").addEventListener("submit", addComment);
// the comment box grows with its lines (up to its CSS max-height); Enter sends, Shift+Enter starts a new line (Markdown lists, tables, code)
function fitCommentInput() {
  const input = $("commentInput");
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`;
}
$("commentInput").addEventListener("input", fitCommentInput);
$("commentInput").addEventListener("keydown", event => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  $("commentForm").requestSubmit();
});
$("taskDetail").addEventListener("click", event => {
  const button = event.target.closest(".copy-task-link");
  if (button) copyTaskLink(button.dataset.link);
  // the due date shows in Pulse's date format; the button opens the browser's date picker on the hidden input
  if (event.target.closest("#detailDueBtn")) {
    if (!taskOwnershipColumn(state.commentTask)) return toast(TASK_NOT_ALLOWED, true);
    const input = $("detailDueInput");
    try {
      input.showPicker();
    } catch {
      input.focus();
    }
  }
});
// the task id's copy button sits in the header's subtitle, outside #taskDetail
$("commentSub").addEventListener("click", async event => {
  if (!event.target.closest("#copyTaskIdBtn") || !state.commentTask) return;
  try {
    await navigator.clipboard.writeText(String(state.commentTask.id));
    toast("Task ID copied");
  } catch {
    toast("Could not copy task ID", true);
  }
});
$("commentEditForm").addEventListener("submit", updateComment);
$("closeCommentEditBtn").addEventListener("click", closeCommentEdit);
$("cancelCommentEditBtn").addEventListener("click", closeCommentEdit);
$("commentEditModal").addEventListener("click", event => {
  if (event.target === $("commentEditModal")) closeCommentEdit();
});
$("commentList").addEventListener("click", event => {
  const item = event.target.closest(".comment[data-id]");
  if (!item) return;
  const comment = state.comments.find(value => String(value.id) === item.dataset.id);
  if (!comment) return;
  if (event.target.closest(".copy-comment")) copyComment(comment);
  else if (event.target.closest(".edit-comment")) openCommentEdit(comment);
  else if (event.target.closest(".delete-comment")) deleteComment(comment);
});
$("taskDue").addEventListener("input", syncDueDatePlaceholder);
$("taskDue").addEventListener("change", syncDueDatePlaceholder);
function findTaskById(id) {
  return (
    state.tasks.find(item => String(item.id) === String(id)) ||
    [...state.kanbanColumns.values()].flatMap(column => column.items).find(item => String(item.id) === String(id))
  );
}
function openTaskFromElement(element) {
  const task = findTaskById(element?.dataset.id);
  if (task) openTaskById(task.id).catch(error => toast(error.message, true)); // the full row: a list holds only TASK_LIST_COLUMNS
}
function clearKanbanDragState() {
  $("taskList")
    .querySelectorAll(".dragging,.drop-target")
    .forEach(element => element.classList.remove("dragging", "drop-target"));
  state.draggingTaskId = null;
}
async function moveTaskToStatus(taskId, status) {
  const task = findTaskById(taskId),
    nextStatus = Number(status);
  if (!task || Number(task.status) === nextStatus) return;
  const ownershipColumn = taskOwnershipColumn(task);
  if (!ownershipColumn) {
    toast(TASK_NOT_ALLOWED, true);
    return;
  }
  const previousStatus = task.status,
    key = String(task.id);
  state.updatingStatusIds.add(key);
  renderTasks();
  try {
    const result = await objectUpdate("task", ownershipColumn, { id: task.id, status: nextStatus });
    if (!wasUpdated(result, task.id)) throw new Error("Couldn't move the task. Refresh and try again.");
    invalidateTaskAggregateCaches();
    task.status = nextStatus;
    if (state.commentTask && String(state.commentTask.id) === key) Object.assign(state.commentTask, { status: nextStatus });
    await placeKanbanTask(task.id, task);
    toast("Status updated");
  } catch (error) {
    toast(error.message, true);
  } finally {
    state.updatingStatusIds.delete(key);
    renderTasks();
  }
}
$("taskList").addEventListener("click", event => {
  const row = event.target.closest(".task-row");
  if (row) openTaskFromElement(row);
});
$("taskList").addEventListener("keydown", event => {
  if ((event.key === "Enter" || event.key === " ") && event.target.matches(".kanban-card")) {
    event.preventDefault();
    openTaskFromElement(event.target);
  }
});
async function setTaskLayout(layout) {
  if (layout === state.taskLayout) return;
  // the filters, status included, stay the same in both layouts
  state.taskLayout = layout;
  syncFilterActions();
  if (layout === "kanban") await loadKanban(true);
  else {
    state.page = 1;
    await loadTasks();
  }
}
$("taskTableViewBtn").addEventListener("click", () => setTaskLayout("table"));
$("taskKanbanViewBtn").addEventListener("click", () => setTaskLayout("kanban"));
$("taskList").addEventListener(
  "scroll",
  event => {
    const cards = event.target.closest?.(".kanban-cards[data-status]");
    if (!cards || state.taskLayout !== "kanban") return;
    if (cards.scrollHeight - cards.scrollTop - cards.clientHeight < 90) loadKanbanColumn(cards.dataset.status);
  },
  true
);
$("taskList").addEventListener("dragstart", event => {
  const card = event.target.closest(".kanban-card[draggable=true]");
  if (!card) return;
  state.draggingTaskId = card.dataset.id;
  card.classList.add("dragging");
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", card.dataset.id);
});
$("taskList").addEventListener("dragover", event => {
  const column = event.target.closest(".kanban-column");
  if (!column || !state.draggingTaskId) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  $("taskList")
    .querySelectorAll(".drop-target")
    .forEach(item => item.classList.remove("drop-target"));
  column.classList.add("drop-target");
});
$("taskList").addEventListener("drop", event => {
  const column = event.target.closest(".kanban-column"),
    taskId = event.dataTransfer.getData("text/plain") || state.draggingTaskId;
  if (!column || !taskId) return;
  event.preventDefault();
  const status = column.dataset.status;
  clearKanbanDragState();
  moveTaskToStatus(taskId, status);
});
$("taskList").addEventListener("dragend", clearKanbanDragState);
$("taskExportBtn").addEventListener("click", openTaskExport);
$("exportForm").addEventListener("submit", exportTasks);
exportRowsEvents($("exportForm"));
$("exportCancelBtn").addEventListener("click", closeTaskExport);
$("exportCloseBtn").addEventListener("click", closeTaskExport);
$("exportModal").addEventListener("click", event => {
  if (event.target === $("exportModal")) closeTaskExport();
});
$("taskRefreshBtn").addEventListener("click", async () => {
  const button = $("taskRefreshBtn");
  button.disabled = true;
  try {
    const refreshed = state.taskLayout === "kanban" ? await loadKanban(true) : await loadTasks();
    if (refreshed) toast("Tasks refreshed");
  } finally {
    button.disabled = false;
  }
});
FILTER_SELECTS.forEach(id =>
  $(id).addEventListener("change", () => (id === "createdFilter" && $(id).value === "custom" ? openCreatedRange() : applyTaskFilters(false)))
);
/* ==== created range ==== */
// Custom range…: two local days (either may be empty), shown in the dropdown as one picked option ("1 Nov – 13 Nov")
function createdRangeLabel(from, to) {
  const year = new Date().getFullYear(),
    day = value => {
      const date = new Date(`${value}T00:00:00`);
      return date.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(date.getFullYear() !== year && { year: "numeric" }) });
    };
  return from && to ? `${day(from)} – ${day(to)}` : from ? `From ${day(from)}` : `Until ${day(to)}`;
}
function openCreatedRange() {
  const [from = "", to = ""] = (state.filters.created || "").startsWith("range:") ? state.filters.created.slice(6).split("|") : [];
  $("createdFilter").value = state.filters.created || ""; // the list keeps its filter until Apply
  $("createdFrom").value = from;
  $("createdTo").value = to;
  $("createdRangeNote").classList.add("hidden");
  openDialog("createdRangeModal");
  setTimeout(() => $("createdFrom").focus(), 0);
}
function closeCreatedRange() {
  closeDialog("createdRangeModal");
}
$("createdRangeForm").addEventListener("submit", event => {
  event.preventDefault();
  const from = $("createdFrom").value,
    to = $("createdTo").value,
    note = message => {
      $("createdRangeNote").textContent = message;
      $("createdRangeNote").classList.remove("hidden");
    };
  if (!from && !to) return note("Pick at least one date.");
  if (from && to && from > to) return note("From must be on or before To.");
  const select = $("createdFilter");
  select.querySelectorAll("option[data-range]").forEach(option => option.remove());
  const option = new Option(createdRangeLabel(from, to), `range:${from}|${to}`);
  option.dataset.range = "true";
  select.add(option);
  select.value = option.value;
  closeCreatedRange();
  applyTaskFilters(false);
});
$("cancelCreatedRangeBtn").addEventListener("click", closeCreatedRange);
$("closeCreatedRangeBtn").addEventListener("click", closeCreatedRange);
for (const id of ["createdFrom", "createdTo"]) $(id).addEventListener("input", () => $("createdRangeNote").classList.add("hidden"));
// My: the Assignee filter set to the signed-in user, applied at once
$("myTasksBtn").addEventListener("click", () => {
  const me = String(state.profile?.id ?? "");
  if (!me || ![...$("assigneeFilter").options].some(option => option.value === me)) return toast("You aren't in the assignee list.", true);
  if ($("assigneeFilter").value === me) return $("clearFiltersBtn").click(); // My again (it's on): the same as Clear filters
  $("assigneeFilter").value = me;
  applyTaskFilters(false);
});
$("filterForm").addEventListener("submit", event => {
  event.preventDefault();
  applyTaskFilters(true);
});
$("searchFilter").addEventListener("input", syncFilterActions);
// picking a column doesn't search until Enter or the search button
$("searchField").addEventListener("change", () => {
  syncSearchField();
  $("searchFilter").focus();
});
$("clearFiltersBtn").addEventListener("click", () => {
  FILTER_SELECTS.forEach(id => ($(id).value = ""));
  $("searchFilter").value = "";
  resetSearchField();
  state.filters = {};
  state.search = "";
  syncFilterActions();
  state.page = 1;
  state.taskLayout === "kanban" ? loadKanban(true) : loadTasks();
});
$("prevBtn").addEventListener("click", () => {
  if (state.page > 1) {
    state.page--;
    loadTasks();
  }
});
$("nextBtn").addEventListener("click", () => {
  if (state.hasNext) {
    state.page++;
    loadTasks();
  }
});
$("taskModal").addEventListener("click", event => {
  if (event.target === $("taskModal")) closeTaskModal();
});
$("commentDrawer").addEventListener("click", event => {
  if (event.target === $("commentDrawer")) closeComments();
});
document.addEventListener("click", event => {
  if (!event.target.closest(".account")) closeAccountMenu();
  if (!event.target.closest("#actionsBtn")) closeActionsMenu(); // a click on an item runs it and closes the menu; one elsewhere only closes it
});
// Escape on a dialog runs its own close (which also clears what it was showing); a running action keeps it open
for (const [id, close] of [
  ["dashboardView", closeDashboard],
  ["calendarView", closeCalendar],
  ["taskModal", closeTaskModal],
  ["commentDrawer", closeComments],
  ["confirmModal", () => closeConfirm(false)],
  ["commentEditModal", closeCommentEdit],
  ["createdRangeModal", closeCreatedRange],
  ["accountDialog", closeAccountDialog],
  ["exportModal", closeTaskExport]
])
  $(id).addEventListener("cancel", event => {
    event.preventDefault();
    close();
  });
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !$("actionsMenu").classList.contains("hidden")) {
    closeActionsMenu();
    $("actionsBtn").focus();
  }
  if (event.key === "Escape") closeAccountMenu();
  else if (
    event.key.toLowerCase() === "n" &&
    !document.querySelector("dialog[open]") &&
    !/input|textarea|select/i.test(document.activeElement.tagName) &&
    state.profile
  )
    openTaskModal();
});
// another tab signed out (its login is gone) or synced (new options in IndexedDB)
window.addEventListener("storage", event => {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  if (state.token && !storedToken()) logout(false);
  else if (state.profile && Number(storedJson(SYNCED_AT_KEY)) > (state.optionsSyncedAt || 0)) {
    state.optionsSyncedAt = Number(storedJson(SYNCED_AT_KEY));
    state.options = null;
    loadOptions().catch(() => {});
  }
});
setInterval(autoSync, 60000);
// keeps the login alive when the tab comes back into view and every minute
function keepAliveTick() {
  if (state.token)
    keepAlive().then(alive => {
      if (!alive && state.token) loginExpired();
    });
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  keepAliveTick();
  autoSync();
});
setInterval(keepAliveTick, 60000);
if (state.token) startApp();

// search box × (the same in every app): empties the box, then searches again like the search button; Enter searches too, an empty box shows everything
document.addEventListener("click", event => {
  const clear = event.target.closest?.(".search-clear");
  if (!clear) return;
  const input = clear.parentElement.querySelector("input");
  input.value = "";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  clear.parentElement.querySelector(".search-submit").click();
  input.focus();
});
