// picker.js: a search box inside long dropdowns; loaded before js/app.js
// - a <select data-searchable> with more than SEARCH_AFTER choices (not counting its empty "All …" option) opens a list with a search box instead of the browser's own list;
//   a shorter one opens the browser's list as usual. The count is checked on every open, so a list that grows gets the search by itself
// - the select keeps the value and gets the change event, so the page's code works as before
// - "Name (1,234)": a count at the end of an option shows at the right; at most MAX_ROWS rows are drawn, typing narrows the rest
// - data-note on the select: one more grey line under the choices (e.g. Pulse's "Showing the first 50,000 users")
(() => {
  const SEARCH_AFTER = 10,
    MAX_ROWS = 200;
  let picker = null;
  const esc = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const isLong = select => [...select.options].filter(option => option.value !== "").length > SEARCH_AFTER;

  function close(focus = false) {
    if (!picker) return;
    const { select, pop } = picker;
    picker = null;
    pop.remove();
    if (focus) select.focus();
  }

  function open(select) {
    close();
    const pop = document.createElement("div"),
      input = document.createElement("input"),
      list = document.createElement("ul");
    pop.className = "select-picker";
    input.className = "input";
    input.type = "search";
    input.placeholder = "Search";
    input.setAttribute("aria-label", "Search " + (select.labels?.[0]?.textContent || select.getAttribute("aria-label") || "options"));
    list.setAttribute("role", "listbox");
    pop.append(input, list);
    (select.closest("dialog") || document.body).append(pop);
    const box = select.getBoundingClientRect(),
      width = Math.max(box.width, Math.min(320, innerWidth - 32)),
      below = innerHeight - box.bottom;
    pop.style.left = Math.max(16, Math.min(box.left, innerWidth - width - 16)) + "px";
    pop.style.width = width + "px";
    if (below < 320 && box.top > below) pop.style.bottom = innerHeight - box.top + 4 + "px";
    else pop.style.top = box.bottom + 4 + "px";
    picker = { select, pop, input, list, active: 0, items: [] };
    render();
    input.focus();
  }

  function render() {
    const { select, input, list } = picker,
      term = input.value.trim().toLowerCase(),
      matched = [...select.options].filter(option => !term || option.value === "" || option.textContent.toLowerCase().includes(term));
    picker.items = matched.slice(0, MAX_ROWS);
    picker.active = Math.max(0, picker.items.findIndex(option => option.value === select.value));
    list.innerHTML =
      picker.items
        .map((option, index) => {
          const [, name, count] = option.textContent.match(/^([\s\S]*?)(?:\s\(([\d,]+)\))?$/);
          return `<li role="option" data-index="${index}" aria-selected="${option.value === select.value}"><span>${esc(name)}</span>${count ? `<small>${esc(count)}</small>` : ""}</li>`;
        })
        .join("") +
      (matched.length > MAX_ROWS ? `<li class="picker-note">${(matched.length - MAX_ROWS).toLocaleString("en-US")} more · type to narrow</li>` : "") +
      (matched.some(option => option.value !== "") ? "" : '<li class="picker-note">No match</li>') +
      (select.dataset.note ? `<li class="picker-note">${esc(select.dataset.note)}</li>` : "");
    move(0);
  }

  function move(step) {
    const rows = picker.list.querySelectorAll('[role="option"]');
    if (!rows.length) return;
    picker.active = Math.max(0, Math.min(rows.length - 1, picker.active + step));
    rows.forEach((row, index) => row.classList.toggle("active", index === picker.active));
    rows[picker.active].scrollIntoView({ block: "nearest" });
  }

  function pick(index) {
    const { select, items } = picker,
      option = items[index];
    if (!option) return;
    close(true);
    if (select.value === option.value) return;
    select.value = option.value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }

  document.addEventListener("mousedown", event => {
    const select = event.target.closest?.("select[data-searchable]");
    if (select && !select.disabled && isLong(select)) {
      event.preventDefault();
      if (picker?.select === select) close(true);
      else open(select);
      return;
    }
    if (picker && !picker.pop.contains(event.target)) close();
  });
  document.addEventListener("keydown", event => {
    const select = event.target.closest?.("select[data-searchable]");
    if (select && !select.disabled && isLong(select) && [" ", "Enter", "ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      open(select);
      return;
    }
    if (!picker || event.target !== picker.input) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(picker.active);
    } else if (event.key === "Escape" || event.key === "Tab") {
      // Escape would also close the dialog the list sits in
      event.preventDefault();
      close(true);
    }
  });
  document.addEventListener("input", event => {
    if (picker && event.target === picker.input) render();
  });
  document.addEventListener("click", event => {
    const row = picker && event.target.closest(".select-picker [role='option']");
    if (row) pick(Number(row.dataset.index));
  });
  addEventListener("resize", () => close());
  document.addEventListener(
    "scroll",
    event => {
      if (picker && !picker.pop.contains(event.target)) close();
    },
    true
  );
})();
