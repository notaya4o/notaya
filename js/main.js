import { h, lockScroll } from "./dom.js";
import { icon } from "./icons.js";
import { t, setLang, getLang, formatTime } from "./i18n.js";
import { prefs, getAccount, saveAccount, wipeAccount, dbName, channelName } from "./session.js";
import { Db } from "./db.js";
import { Store } from "./store.js";
import { GitHub } from "./github.js";
import { Sync } from "./sync.js";
import { FileLoader } from "./files.js";
import { openEditor, closeEditor, isEditorOpen, openNoteId, receiveFiles, commitTyping } from "./editor.js";
import { openSettings, closeSettings, isSettingsOpen } from "./settings.js";
import { showSetup } from "./setup.js";
import { watchCards } from "./notemenu.js";
import { ask } from "./dialogs.js";
import { toast } from "./toast.js";
import { renderCard, layoutGrids, setLoader } from "./cards.js";

const PAGE = 80;
const STATUS_ICON = { saved: "saved", syncing: "refresh", offline: "offline", error: "error" };
const app = document.getElementById("app");
const menu = document.getElementById("menu");
const view = { view: "notes", label: null, query: "" };

let account, store, sync, loader, channel;
let main, searchInput, clearButton, shown = PAGE, drawTimer, openedHere = false, lastSync = 0, storageFull = false;

/* Start */

async function start() {
  account = getAccount();
  if (!account) { showSetup(app, async (next) => { await connect(next); }); return; }
  let db;
  try { db = await Db.open(dbName(account)); }
  catch { app.replaceChildren(h("main", { class: "setup" }, h("p", { class: "lead" }, t("storageBlocked")))); return; }

  store = await new Store(db).load();
  lastSync = (await store.getMeta("lastSync")) ?? 0;
  const api = new GitHub(account);
  loader = new FileLoader(store, api);
  setLoader(loader);
  sync = new Sync({ api, store, lock: (fn) => navigator.locks ? navigator.locks.request(dbName(account), fn) : fn() });

  store.on("change", drawSoon);
  store.on("storage-error", () => { storageFull = true; drawStatus(); });
  store.on("persisted", ({ id }) => { storageFull = false; channel.postMessage({ note: id }); });
  store.on("file", ({ path }) => channel.postMessage({ file: path }));
  sync.onChange(() => { lastSync = sync.lastSync || lastSync; drawStatus(); });
  channel = new BroadcastChannel(channelName(account));
  channel.onmessage = ({ data }) => {
    if (data.note) store.reload(data.note);
    else if (data.file) store.reloadFile(data.file);
    else if (data.bye) location.replace(location.pathname);
  };
  drawShell();
  route();
  document.fonts.ready.then(layoutGrids);
  sync.sync();
}

async function connect(next) {
  saveAccount(next);
  navigator.storage?.persist?.();
  history.replaceState(null, "", location.pathname + location.search);
  await start();
}

async function disconnect() {
  closeSettings();
  sync.stop();
  store.db.close();
  channel.postMessage({ bye: true });
  channel.close();
  await wipeAccount(account);
  prefs.remove("setup-step"); prefs.remove("setup-fields");
  location.replace(location.pathname + location.search); // a reload also clears everything held in memory
}

/* Main screen */

function drawShell() {
  searchInput = h("input", {
    type: "search", class: "search-input", placeholder: t("search"), "aria-label": t("search"),
    autocomplete: "off", enterkeyhint: "search", dir: "auto", value: view.query,
    oninput: () => { view.query = searchInput.value; shown = PAGE; draw(); },
    onkeydown: (e) => { if (e.key === "Enter") searchInput.blur(); },
  });
  clearButton = h("button", { class: "icon-button", type: "button", "aria-label": t("clearSearch"),
    onclick: () => { searchInput.value = view.query = ""; draw(); searchInput.focus(); } }, icon("close"));
  main = h("main", { id: "main" });
  app.replaceChildren(
    h("header", { class: "topbar" },
      h("button", { class: "icon-button menu-button", type: "button", "aria-label": t("menu"), "aria-haspopup": "dialog", onclick: openMenu }, icon("menu")),
      h("div", { class: "search", role: "search" }, icon("search"), searchInput, clearButton)),
    main,
    h("button", { class: "new-note", type: "button", onclick: () => { location.hash = "new"; } }, icon("plus", 24), h("span", {}, t("newNote"))));
  draw();
}

function statusButton() {
  const label = storageFull ? "error" : sync.label;
  return h("button", { class: "status", type: "button", data: { state: label }, title: t("syncNow"), "aria-label": `${t(label)}. ${t("syncNow")}`,
    onclick: () => {
      if (label === "offline") toast(t("offlineHint"));
      else if (label === "error") toast(errorText());
      sync.sync({ force: true }).then(() => { if (label === "saved" && sync.label === "saved") toast(t("savedHint")); });
    } }, icon(STATUS_ICON[label], 18), h("span", {}, t(label)));
}

function errorText() {
  if (storageFull) return t("err_storage");
  const { kind, retryAt } = sync.error ?? {};
  if (kind === "rate") return t("err_rate", formatTime(retryAt));
  return t({ auth: "err_auth", forbidden: "err_forbidden", notfound: "err_notfound", public: "err_public", server: "err_server", file: "err_file" }[kind] ?? "err_other");
}

function banner() {
  if (!storageFull && sync.state !== "error") return h("div", { class: "banner-slot" });
  const needsToken = ["auth", "forbidden", "notfound"].includes(sync.error?.kind);
  const action = storageFull || sync.error?.kind === "rate" || sync.error?.kind === "file" ? null
    : h("button", { class: "button", type: "button", onclick: () => needsToken ? goSettings(true) : sync.sync({ force: true }) }, t(needsToken ? "replaceToken" : "tryAgain"));
  return h("div", { class: "banner-slot" }, h("div", { class: "banner" }, icon("error"), h("p", {}, errorText()), action));
}

// Status changes often, so it is redrawn on its own.
function drawStatus() {
  if (!main) return;
  const old = main.querySelector(".status");
  const label = storageFull ? "error" : sync.label;
  if (old && old.dataset.state !== label) {
    const next = statusButton(), hadFocus = document.activeElement === old;
    old.replaceWith(next);
    if (hadFocus) next.focus();
  }
  const text = label === "error" ? errorText() : "";
  const slot = main.querySelector(".banner-slot");
  if (slot && slot.textContent && !text || text && !slot?.textContent.startsWith(text)) slot?.replaceWith(banner());
  if (firstLoad() || main.querySelector(".loading")) draw();
}

const firstLoad = () => !lastSync && !store.notes().length && sync.state === "syncing";

function drawSoon() {
  if (isEditorOpen()) return; // the list is redrawn when the note closes
  drawTimer ??= setTimeout(() => { drawTimer = null; draw(); }, 60);
}

const viewTitle = () => view.view === "label" ? labelTitle(view.label) : t(view.view);
const labelTitle = (l) => l === "Conflict copy" ? t("conflictCopy") : l;

function draw() {
  clearButton.hidden = !view.query;
  const all = store.list(view);
  const home = view.view === "notes" && !view.query;
  const ordered = home ? [...all.filter((n) => n.pinned), ...all.filter((n) => !n.pinned)] : all;
  const visible = ordered.slice(0, shown);
  const pinned = home ? visible.filter((n) => n.pinned) : [];
  const rest = home ? visible.filter((n) => !n.pinned) : visible;
  const focused = document.activeElement?.closest?.(".card")?.dataset.id;

  const content = [banner(), h("div", { class: "section-row" },
    h("h1", { class: pinned.length ? "visually-hidden" : "view-title", dir: "auto" }, viewTitle()),
    pinned.length > 0 && h("h2", { class: "section-title" }, t("pinned")),
    view.view === "trash" && all.length > 0 && !view.query && h("button", { class: "button quiet", type: "button", onclick: emptyTrash }, t("emptyTrashAction")),
    statusButton())];
  if (firstLoad()) content.push(skeleton());
  else if (!all.length) content.push(emptyState());
  if (pinned.length) content.push(grid(pinned));
  if (pinned.length && rest.length) content.push(h("h2", { class: "section-title section-gap" }, t("others")));
  if (rest.length) content.push(grid(rest));
  if (ordered.length > shown) content.push(sentinel());
  main.replaceChildren(...content);
  layoutGrids();
  if (focused) focusCard(focused);
}

const grid = (notes) => h("ul", { class: "grid", role: "list" }, notes.map(renderCard));
const focusCard = (id) => main.querySelector(`.card[data-id="${CSS.escape(id)}"] a`)?.focus({ preventScroll: true });

// Long lists are drawn in portions while scrolling.
const more = new IntersectionObserver((entries) => {
  if (!entries.some((e) => e.isIntersecting)) return;
  more.disconnect();
  shown += PAGE;
  draw();
}, { rootMargin: "1200px" });
function sentinel() { const el = h("div", { class: "sentinel" }); more.disconnect(); more.observe(el); return el; }

function skeleton() {
  const p = sync.progress;
  return h("div", { class: "loading" }, h("p", { role: "status" }, p?.total ? t("loadingCount", p.done, p.total) : t("loadingNotes")),
    h("div", { class: "skeleton", "aria-hidden": "true" }, Array.from({ length: 8 }, () => h("div"))));
}

function emptyState() {
  const key = view.query ? "Search" : view.view === "notes" && !lastSync && sync.state !== "syncing" ? "Unloaded" : { notes: "Notes", archive: "Archive", trash: "Trash", label: "Label" }[view.view];
  return h("div", { class: "empty" }, h("p", { class: "empty-title" }, t("empty" + key)), h("p", {}, t(`empty${key}Hint`)));
}

async function emptyTrash() {
  const notes = store.list({ view: "trash" });
  if (!await ask({ title: t("deleteAllTitle", notes.length), text: t("cannotUndo"), action: t("deleteForever") })) return;
  for (const n of notes) await store.purge(n.id);
  toast(t("deletedForever"));
}

/* Menu */

function openMenu() {
  const go = (next, label = null) => { Object.assign(view, { view: next, label, query: "" }); shown = PAGE; menu.close(); drawShell(); scrollTo(0, 0); };
  const link = (name, text, next, label) => {
    const current = view.view === next && view.label === (label ?? null);
    return h("button", { class: "menu-item", type: "button", "aria-current": current ? "page" : undefined, onclick: () => go(next, label) },
      icon(name), h("span", { dir: "auto" }, text));
  };
  const lang = (code, text) => h("button", { class: "segment", type: "button", lang: code, "aria-pressed": String(getLang() === code),
    onclick: () => { setLang(code); prefs.set("lang", code); menu.close(); drawShell(); } }, text);
  const labels = store.labels();
  menu.setAttribute("aria-label", t("menu"));
  menu.replaceChildren(
    h("div", { class: "drawer-head" }, h("span", { class: "drawer-title" }, t("appName")),
      h("button", { class: "icon-button", type: "button", "aria-label": t("closeMenu"), onclick: () => menu.close() }, icon("close"))),
    h("nav", { "aria-label": t("menu") },
      link("notes", t("notes"), "notes"), link("archive", t("archive"), "archive"), link("trash", t("trash"), "trash"),
      h("button", { class: "menu-item", type: "button", onclick: () => { menu.close(); goSettings(); } }, icon("settings"), h("span", {}, t("settings"))),
      labels.length > 0 && h("h2", { class: "drawer-section" }, t("labels")),
      labels.map((l) => link("label", labelTitle(l), "label", l))),
    h("div", { class: "drawer-foot" }, icon("language"), h("div", { class: "segments", role: "group", "aria-label": t("language") }, lang("en", "English"), lang("ar", "العربية"))));
  menu.showModal();
}
lockScroll(menu, "nav");
menu.addEventListener("click", (e) => { if (e.target === menu) menu.close(); });

/* The address decides what is open, so the phone's Back button closes it. */

let focusToken = false;
const goSettings = (token = false) => { focusToken = token; location.hash = "settings"; };

function setStatus(id, status, message) {
  const note = store.note(id), before = note.status;
  note.status = status;
  store.save(note, { touch: false });
  toast(message, { label: t("undo"), run: () => { const n = store.note(id); if (n) { n.status = before; store.save(n, { touch: false }); } } });
}

watchCards(app, () => store && { store, setStatus });

function closeAll() {
  document.getElementById("note-menu").close();
  document.getElementById("viewer").close();
  if (isEditorOpen()) { const id = openNoteId(); closeEditor(); draw(); focusCard(id); }
  if (isSettingsOpen()) closeSettings();
}
function leave() {
  closeAll();
  if (openedHere) history.back(); else history.replaceState(null, "", location.pathname + location.search);
}

function route() {
  if (!store) return;
  let hash = "";
  try { hash = decodeURIComponent(location.hash.slice(1)); } catch { /* broken link */ }
  if (hash.startsWith("note/") && openNoteId() === hash.slice(5)) return;
  closeAll();
  const ctx = { store, sync, loader, leave, setStatus };
  if (hash === "new") openEditor(null, { ...ctx, label: view.view === "label" ? view.label : null });
  else if (hash.startsWith("note/") && store.note(hash.slice(5))) openEditor(hash.slice(5), ctx);
  else if (hash === "settings") {
    openSettings({ ...ctx, account, lastSync: () => lastSync, onDisconnect: disconnect, onToken: (next) => {
      saveAccount(next); account = next;
      sync.api.auth = next.token;
      sync.error = null; sync.checked = false;
      sync.sync({ force: true });
    } }, { focusToken });
    focusToken = false;
  } else if (hash) history.replaceState(null, "", location.pathname + location.search);
}
addEventListener("hashchange", () => { openedHere = Boolean(location.hash); route(); });

/* Syncing with the outside world */

let lastWake = 0;
async function wake() {
  if (!sync || Date.now() - lastWake < 3000) return;
  lastWake = Date.now();
  await store.refresh();
  sync.sync();
}
addEventListener("focus", wake);
addEventListener("online", () => sync?.sync({ force: true }));
addEventListener("offline", () => sync?.sync());
addEventListener("pagehide", () => { commitTyping(); store?.flush(); });
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") wake();
  else if (store) { commitTyping(); store.flush(); if (store.pending()) sync.sync(); }
});
addEventListener("resize", layoutGrids);

// Keyboard users see a frame around the note text they are in.
document.addEventListener("keydown", (e) => { if (e.key === "Tab") document.documentElement.dataset.keys = ""; }, true);
document.addEventListener("pointerdown", () => { delete document.documentElement.dataset.keys; }, true);

document.addEventListener("keydown", (e) => {
  if (e.key === "/" && main && !document.querySelector("dialog[open]") && e.target !== searchInput) { e.preventDefault(); searchInput.focus(); }
});

/* Files dropped or pasted on the page. In an open note they are added to it. */

const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files");
function takeFiles(files) {
  if (!store || !files.length || isSettingsOpen()) return;
  if (!isEditorOpen()) { location.hash = "new"; openedHere = true; route(); }
  receiveFiles(files);
}
addEventListener("dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); document.body.classList.add("dropping"); } });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dropping"); });
addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  document.body.classList.remove("dropping");
  takeFiles([...e.dataTransfer.files]);
});
addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length && !isEditorOpen() && e.target !== searchInput) { e.preventDefault(); takeFiles(files); }
});

/* Offline app files */

async function registerWorker() {
  if (!("serviceWorker" in navigator) || document.documentElement.dataset.storage) return;
  const url = window.trustedTypes?.createPolicy("notes-worker", { createScriptURL: () => "sw.js" }).createScriptURL("") ?? "sw.js";
  const reg = await navigator.serviceWorker.register(url);
  const offer = (worker) => toast(t("updateReady"), { label: t("reload"), stay: true, run: async () => {
    await store?.flush();
    navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
    worker.postMessage("activate");
  } });
  if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
  reg.addEventListener("updatefound", () => {
    const worker = reg.installing;
    worker?.addEventListener("statechange", () => { if (worker.state === "installed" && navigator.serviceWorker.controller) offer(worker); });
  });
}

// Another site must not be able to show this app inside its own page.
function isFramed() {
  if (window.top === window.self) return false;
  try { return window.top.location.origin !== location.origin; } catch { return true; }
}

setLang(prefs.get("lang") || (navigator.language.startsWith("ar") ? "ar" : "en"));
if (isFramed()) {
  app.replaceChildren(h("main", { class: "setup" }, h("p", { class: "lead" }, t("framed")), h("a", { class: "button accent-link", href: location.href, target: "_blank", rel: "noopener" }, t("openAlone"))));
} else {
  start();
  registerWorker().catch(() => { /* works without it, only not offline */ });
}
