import { h, noteDir, lockScroll } from "./dom.js";
import { icon } from "./icons.js";
import { t, formatDate, formatSize } from "./i18n.js";
import { COLORS, attachmentPath, isEmptyNote, newId } from "./format.js";
import { addFiles, isImage, removeAttachment } from "./files.js";
import { prefs } from "./session.js";
import { toast, rescueToast } from "./toast.js";
import { ask } from "./dialogs.js";
import { openViewer } from "./viewer.js";
import { labelText } from "./cards.js";

const dialog = document.getElementById("editor");
lockScroll(dialog, ".editor-scroll, .panel");
let note, ctx, store, bodyEl, panelEl, editedEl, statusEl, mediaEl, filesEl, chipsEl, isNew, openPanel, offs = [];

export const isEditorOpen = () => dialog.open;
export const openNoteId = () => dialog.open ? note.id : null;

function blankNote(label) {
  const now = new Date().toISOString();
  return { id: newId(), title: "", color: "none", pinned: false, labels: label ? [label] : [], status: "active",
    created: now, updated: now, attachments: [], blocks: [] };
}
// The editor always offers a place to write above a checklist.
function withTextBlock(n) { if (n.blocks[0]?.type !== "text") n.blocks.unshift({ type: "text", text: "" }); return n; }

// ctx: { store, sync, loader, leave(), setStatus(id, status, message), label, files }
export function openEditor(id, context) {
  ctx = context; store = ctx.store;
  isNew = !id;
  note = withTextBlock(id ? store.note(id) : blankNote(ctx.label));
  openPanel = null;
  offs.forEach((off) => off());
  offs = [
    store.on("replaced", (e) => e.id === note.id && takeNewVersion()),
    store.on("conflict", (e) => e.id === note.id && followCopy(e.copyId)),
    store.on("file", () => renderFiles()),
    ctx.sync.onChange(() => { statusEl.textContent = t(ctx.sync.label); showProgress(); }),
  ];
  render();
  if (!dialog.open) dialog.showModal();
  fitAll();
  if (isNew) bodyEl.querySelector(".block-text").focus();
  else dialog.focus();
}

export function closeEditor() {
  commitTyping();
  offs.forEach((off) => off());
  offs = [];
  for (const b of note.blocks) if (b.type === "list") b.items = b.items.filter((i) => i.text.trim());
  note.blocks = note.blocks.filter((b) => b.type === "list" ? b.items.length : b.text.trim());
  if (isNew && isEmptyNote(note) && store.get(note.id)) store.purge(note.id);
  rescueToast(dialog);
  dialog.close();
  store.flush();
}
// Keeps text still sitting in the "Add item" field when the app closes.
export function commitTyping() { if (dialog.open) dialog.querySelectorAll(".add-item input").forEach((el) => el.value.trim() && el.dispatchEvent(new Event("blur"))); }
dialog.addEventListener("cancel", (e) => { e.preventDefault(); openPanel ? togglePanel(null) : ctx.leave(); });
dialog.addEventListener("pointerdown", (e) => { if (e.target === dialog) ctx.leave(); });

function changed(touch = true) {
  if (isEmptyNote(note) && !store.get(note.id)) return;
  store.save(note, { touch });
  if (location.hash === "#new") history.replaceState(history.state, "", `#note/${encodeURIComponent(note.id)}`);
  bodyEl.dir = noteDir(note);
  editedEl.firstChild.textContent = t("edited", formatDate(note.updated));
}

/* Changes that arrive from GitHub or another tab while the note is open */

function takeNewVersion() {
  const fresh = store.note(note.id);
  if (!fresh) { ctx.leave(); toast(t("deletedElsewhere")); return; }
  note = withTextBlock(fresh);
  keepPlace(render);
}
function followCopy(copyId) {
  note = withTextBlock(store.note(copyId));
  history.replaceState(history.state, "", `#note/${encodeURIComponent(copyId)}`);
  keepPlace(render);
  toast(t("changedElsewhere"));
}
// Redraws without losing the cursor or scroll position.
function keepPlace(draw) {
  const fields = () => [...bodyEl.querySelectorAll("textarea, input[type=text]")];
  const active = document.activeElement;
  const at = fields().indexOf(active), start = active?.selectionStart, end = active?.selectionEnd;
  const top = dialog.querySelector(".editor-scroll").scrollTop;
  openPanel = null;
  draw(); fitAll();
  dialog.querySelector(".editor-scroll").scrollTop = top;
  const field = at >= 0 && fields()[at];
  if (field) { field.focus({ preventScroll: true }); field.setSelectionRange(start, end); } else dialog.focus();
}

function fit(area) {
  if (CSS.supports("field-sizing", "content")) return;
  area.style.height = "auto";
  area.style.height = `${area.scrollHeight}px`;
}
const fitAll = () => dialog.querySelectorAll("textarea").forEach(fit);

const tool = (name, label, onclick, extra = {}) =>
  h("button", { class: "icon-button", type: "button", "aria-label": label, title: label, onclick, ...extra }, icon(name, 22));

function render() {
  dialog.setAttribute("aria-label", note.title || t("note"));
  dialog.setAttribute("tabindex", "-1");
  dialog.dataset.color = note.color;
  const trashed = note.status === "trash";
  const pin = tool("pin", t(note.pinned ? "unpin" : "pin"), () => {
    note.pinned = !note.pinned;
    changed(false);
    pin.setAttribute("aria-pressed", String(note.pinned));
    pin.title = t(note.pinned ? "unpin" : "pin");
    pin.setAttribute("aria-label", pin.title);
  }, { "aria-pressed": String(note.pinned) });

  bodyEl = h("div", { class: "editor-body", dir: noteDir(note), inert: trashed });
  panelEl = h("div", { class: "panel", hidden: true });
  editedEl = h("p", { class: "edited" }, h("bdi", {}, t("edited", formatDate(note.updated))));
  statusEl = h("span", { class: "editor-status" }, t(ctx.sync.label));
  renderBody();

  const leave = (status, message) => { const { id } = note; ctx.leave(); if (store.note(id)) ctx.setStatus(id, status, message); };
  const panelTool = (name, label, panel) => tool(name, t(label), () => togglePanel(panel), { "aria-expanded": "false", data: { panel } });
  dialog.replaceChildren(h("div", { class: "sheet" },
    h("div", { class: "editor-top" }, tool("back", t("close"), () => ctx.leave()), statusEl, !trashed && pin),
    h("div", { class: "editor-scroll" }, bodyEl),
    panelEl,
    h("div", { class: "toolbar", role: "toolbar", "aria-label": t("actions") }, trashed ? [
      h("button", { class: "button", type: "button", onclick: () => leave("active", t("restored")) }, t("restore")),
      h("button", { class: "button", type: "button", onclick: async () => {
        const { id } = note;
        if (!await ask({ title: t("deleteOneTitle"), text: t("cannotUndo"), action: t("deleteForever") })) return;
        ctx.leave();
        await store.purge(id);
        toast(t("deletedForever"));
      } }, t("deleteForever")),
    ] : [
      tool("list", t("checklist"), addChecklist),
      panelTool("image", "photo", "photo"),
      tool("attach", t("attach"), () => pickFiles()),
      panelTool("palette", "color", "color"),
      panelTool("label", "label", "labels"),
      note.status === "archived"
        ? tool("unarchive", t("fromArchive"), () => leave("active", t("unarchived")))
        : tool("archive", t("toArchive"), () => leave("archived", t("archived"))),
      tool("trash", t("toTrash"), () => leave("trash", t("trashed"))),
    ])));
  if (dialog.open) renderFiles();
}

function renderBody() {
  const title = h("textarea", {
    class: "title-input", rows: 1, placeholder: t("title"), "aria-label": t("title"), dir: "auto", value: note.title,
    oninput: () => { if (title.value.includes("\n")) title.value = title.value.replace(/\n/g, " "); note.title = title.value; fit(title); changed(); },
    onkeydown: (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); bodyEl.querySelector(".block-text").focus(); } },
  });
  mediaEl = h("div", { class: "media" });
  filesEl = h("ul", { class: "files", role: "list" });
  chipsEl = h("ul", { class: "chips", role: "list" });
  bodyEl.replaceChildren(mediaEl, title, ...note.blocks.map((b, i) => b.type === "text" ? textBlock(b, i) : listBlock(b)), filesEl, chipsEl, editedEl);
  renderChips();
  renderFiles();
}

function renderChips() {
  chipsEl.replaceChildren(...note.labels.map((l) => h("li", { class: "chip", dir: "auto" }, labelText(l))));
}

/* Photos and files */

function renderFiles() {
  const images = note.attachments.filter(isImage);
  const files = note.attachments.filter((a) => !isImage(a));
  mediaEl.classList.toggle("many", images.length > 1);
  mediaEl.replaceChildren(...images.map(photo));
  filesEl.replaceChildren(...files.map(fileRow));
  mediaEl.hidden = !images.length;
  filesEl.hidden = !files.length;
  showProgress();
}

const fileInfo = (a) => store.files.get(attachmentPath(note.id, a));

function photo(a) {
  const img = h("img", { alt: a.name, width: a.width, height: a.height });
  const state = h("span", { class: "upload-state", data: { path: attachmentPath(note.id, a) } });
  const button = h("button", { class: "photo", type: "button", "aria-label": `${t("openPhoto")}: ${a.name}`, onclick: () => {
    if (button.classList.contains("missing")) return load();
    openViewer({ src: img.src, attachment: a, onDownload: () => download(a), onRemove: () => remove(a), onRetry: fileInfo(a)?.error && (() => retry(a)) });
  } }, img, state);
  const { id } = note;
  const load = async () => {
    button.classList.remove("missing");
    try { img.src = ctx.loader.urls.get(attachmentPath(id, a)) ?? await ctx.loader.imageUrl(id, a); }
    catch { button.classList.add("missing"); state.textContent = t("loadPhoto"); }
  };
  img.onerror = () => { button.classList.add("missing"); state.textContent = a.name; };
  load();
  return button;
}

function fileRow(a) {
  return h("li", { class: "file" }, icon("file"),
    h("span", { class: "file-name" }, h("bdi", {}, a.name), h("span", { class: "file-size upload-state", data: { path: attachmentPath(note.id, a), size: a.size ?? "" } })),
    fileInfo(a)?.error && h("button", { class: "button quiet", type: "button", onclick: () => retry(a) }, t("tryAgain")),
    tool("download", `${t("downloadFile")}: ${a.name}`, () => download(a)),
    tool("close", `${t("removeFile")}: ${a.name}`, () => remove(a)));
}

// Uploads report often, so only the text changes, never the layout.
function showProgress() {
  for (const el of bodyEl.querySelectorAll(".upload-state")) {
    if (el.closest(".missing")) continue;
    const f = store.files.get(el.dataset.path), p = ctx.sync.uploads.get(el.dataset.path);
    const size = el.dataset.size ? formatSize(Number(el.dataset.size)) : "";
    const state = f?.error ? t("uploadFailed") : p !== undefined ? t("uploading", Math.round(p * 100)) : f?.state === "pending" ? t("waitingUpload") : "";
    el.textContent = size && state ? `${size}, ${state}` : state || size;
    el.style.setProperty("--p", p ?? 0);
    el.classList.toggle("active", p !== undefined);
  }
}

async function download(a) {
  try { await ctx.loader.download(note.id, a); } catch { toast(t("fileUnavailable")); }
}
async function retry(a) {
  const file = await store.getFile(attachmentPath(note.id, a));
  if (file) await store.putFile({ ...file, error: undefined });
  changed(false);
}
async function remove(a) {
  const target = note;
  const undo = await removeAttachment(store, target, a);
  store.save(target);
  renderFiles();
  toast(t("fileRemoved"), { label: t("undo"), run: async () => { await undo(); store.save(target); if (dialog.open && note === target) renderFiles(); } });
}

function pickFiles(options = {}) {
  const input = h("input", { type: "file", multiple: !options.capture, ...options });
  input.onchange = () => { if (openPanel) togglePanel(null); receiveFiles([...input.files]); };
  input.click();
}

export async function receiveFiles(files) {
  if (!files.length || note.status === "trash") return;
  const target = note;
  toast(t("addingFiles"));
  const errors = [];
  const added = await addFiles(store, target, files, { keepOriginal: prefs.get("keep-original") === "1",
    onError: (code, name) => errors.push(t({ tooBig: "fileTooBig", unreadable: "fileUnreadable", noSpace: "fileNoSpace" }[code], name)) });
  if (added) {
    if (note === target && dialog.open) { changed(); renderFiles(); } else store.save(target);
  }
  if (errors.length) toast(errors.join("\n")); else document.getElementById("toast").classList.remove("show");
}

addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (!dialog.open || !files.length || e.clipboardData.types.includes("text/plain")) return;
  e.preventDefault();
  receiveFiles(files);
});

function textBlock(block, index) {
  const alone = note.blocks.length === 1;
  const area = h("textarea", {
    class: "block-text" + (index === 0 && !alone && !block.text ? " slim" : ""), rows: 1, dir: "auto",
    placeholder: index === 0 ? t("note") : "", "aria-label": t("note"), value: block.text,
    oninput: () => { block.text = area.value; fit(area); changed(); },
  });
  return area;
}

function addChecklist() {
  let block = note.blocks.find((b) => b.type === "list");
  if (!block) { block = { type: "list", items: [] }; note.blocks.push(block); renderBody(); fitAll(); }
  bodyEl.querySelector(".add-item input").focus();
}

// Follows the finger with transforms only. Moving the row in the page itself
// would make the browser let go of the pointer and end the drag early.
function dragRow(e, handle, onDrop) {
  const el = handle.closest("li"), ul = el.parentElement, scroller = el.closest(".editor-scroll");
  const rows = [...ul.children], from = rows.indexOf(el);
  const box = rows.map((r) => ({ top: r.offsetTop, height: r.offsetHeight })), own = box[from], last = box.at(-1);
  const startY = e.clientY, startScroll = scroller.scrollTop;
  let y = startY, to = from, frame;

  const place = () => {
    const dy = Math.max(box[0].top - own.top, Math.min(last.top + last.height - own.top - own.height, y - startY + scroller.scrollTop - startScroll));
    const top = own.top + dy, middle = (b) => b.top + b.height / 2;
    to = from;
    while (to < rows.length - 1 && top + own.height > middle(box[to + 1])) to++;
    while (to > 0 && to <= from && top < middle(box[to - 1])) to--;
    rows.forEach((r, i) => {
      const shift = i === from ? dy : i > from && i <= to ? -own.height : i < from && i >= to ? own.height : 0;
      r.style.transform = shift ? `translateY(${shift}px)` : "";
    });
  };
  // Long lists scroll while the row is held near the top or bottom.
  const scroll = () => {
    const r = scroller.getBoundingClientRect(), edge = 56;
    const by = y < r.top + edge ? y - r.top - edge : y > r.bottom - edge ? y - r.bottom + edge : 0;
    if (by) { scroller.scrollTop += Math.max(-12, Math.min(12, by / 4)); place(); }
    frame = requestAnimationFrame(scroll);
  };
  const onMove = (ev) => { if (ev.pointerId === e.pointerId) { y = ev.clientY; place(); } };
  const stop = new AbortController();
  const end = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    stop.abort();
    cancelAnimationFrame(frame);
    ul.classList.remove("sorting");
    el.classList.remove("dragging");
    for (const r of rows) r.style.transform = "";
    // The list may have been replaced by a newer version in the meantime.
    if (ev.type !== "pointercancel" && el.isConnected && to !== from) onDrop(to);
  };
  handle.setPointerCapture(e.pointerId);
  ul.classList.add("sorting");
  el.classList.add("dragging");
  // On the window, so the drag also ends if the row disappears.
  addEventListener("pointermove", onMove, { signal: stop.signal });
  addEventListener("pointerup", end, { signal: stop.signal });
  addEventListener("pointercancel", end, { signal: stop.signal });
  frame = requestAnimationFrame(scroll);
}

function listBlock(block) {
  const root = h("div", { class: "checklist" });
  const draw = (focusItem, part = "textarea") => {
    const open = block.items.filter((i) => !i.done);
    const done = block.items.filter((i) => i.done);
    block.items = [...open, ...done];
    const add = h("input", {
      type: "text", placeholder: t("addItem"), "aria-label": t("addItem"), dir: "auto", enterkeyhint: "enter",
      onkeydown: (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); commit(true); } },
      onblur: () => commit(false),
    });
    const commit = (stay) => {
      const text = add.value.trim();
      if (!text) return;
      add.value = "";
      block.items.splice(block.items.filter((i) => !i.done).length, 0, { text, done: false });
      changed(); draw();
      if (stay) root.querySelector(".add-item input").focus();
    };
    const rows = new Map(block.items.map((i) => [i, row(i)]));
    root.replaceChildren(
      h("ul", { class: "items", role: "list" }, open.map((i) => rows.get(i))),
      h("label", { class: "add-item" }, h("span", { class: "check-slot" }, icon("plus")), add),
      h("ul", { class: "items", role: "list" }, done.map((i) => rows.get(i))));
    root.querySelectorAll("textarea").forEach(fit);
    if (focusItem) rows.get(focusItem)?.querySelector(part).focus();
  };

  const move = (item, to) => {
    const group = block.items.filter((i) => i.done === item.done);
    if (to < 0 || to >= group.length) return false;
    group.splice(group.indexOf(item), 1);
    group.splice(to, 0, item);
    block.items = item.done ? [...block.items.filter((i) => !i.done), ...group] : [...group, ...block.items.filter((i) => i.done)];
    changed();
    return true;
  };

  const row = (item) => {
    const area = h("textarea", {
      rows: 1, dir: "auto", "aria-label": t("item"), value: item.text,
      oninput: () => { area.value = area.value.replace(/\n/g, " "); item.text = area.value; fit(area); changed(); },
      onkeydown: (e) => {
        if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); root.querySelector(".add-item input").focus(); }
        if (e.key === "Backspace" && !area.value) { e.preventDefault(); drop(); }
      },
    });
    const drop = () => {
      const i = block.items.indexOf(item);
      block.items.splice(i, 1); changed(); draw(block.items[Math.max(0, i - 1)]);
    };
    const handle = h("button", {
      class: "icon-button handle", type: "button", "aria-label": t("reorder"), title: t("reorder"),
      onkeydown: (e) => {
        const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const to = block.items.filter((i) => i.done === item.done).indexOf(item) + step;
        if (move(item, to)) { draw(item, ".handle"); toast(t("moved", to + 1)); }
      },
      onpointerdown: (e) => {
        if (e.button || !e.isPrimary) return;
        e.preventDefault();
        dragRow(e, handle, (to) => { move(item, to); draw(); });
      },
    }, icon("grip"));
    return h("li", { class: "item" + (item.done ? " done" : "") },
      h("label", { class: "check-slot" },
        h("input", { type: "checkbox", checked: item.done, "aria-label": `${t("tick")}: ${item.text}`, onchange: (e) => { item.done = e.target.checked; changed(); draw(item, "input"); } }),
        h("span", { class: "tick" }, icon("check", 14))),
      area,
      h("button", { class: "icon-button remove", type: "button", "aria-label": `${t("removeItem")}: ${item.text}`, onclick: drop }, icon("close", 18)),
      handle);
  };
  draw();
  return root;
}

function togglePanel(name) {
  const last = openPanel;
  openPanel = name === openPanel ? null : name;
  for (const b of dialog.querySelectorAll("[data-panel]")) b.setAttribute("aria-expanded", String(b.dataset.panel === openPanel));
  panelEl.hidden = !openPanel;
  if (openPanel) panelEl.replaceChildren({ color: colorPanel, labels: labelPanel, photo: photoPanel }[openPanel]());
  if (openPanel) (panelEl.querySelector("input:checked") ?? panelEl.querySelector("button, input"))?.focus({ preventScroll: true });
  else dialog.querySelector(`[data-panel="${last}"]`)?.focus();
}

function photoPanel() {
  const hasCamera = matchMedia("(pointer: coarse)").matches;
  return h("div", { class: "photo-panel" },
    hasCamera && h("button", { class: "button", type: "button", onclick: () => pickFiles({ accept: "image/*", capture: "environment" }) }, icon("camera"), t("takePhoto")),
    h("button", { class: "button", type: "button", onclick: () => pickFiles({ accept: "image/*" }) }, icon("image"), t("choosePhotos")),
    h("label", { class: "label-option" },
      h("input", { type: "checkbox", checked: prefs.get("keep-original") === "1", onchange: (e) => prefs.set("keep-original", e.target.checked ? "1" : "0") }),
      h("span", {}, t("keepOriginal"))));
}

function colorPanel() {
  return h("div", { class: "swatches", role: "radiogroup", "aria-label": t("color") }, COLORS.map((c) =>
    h("label", { class: "swatch", data: { color: c }, title: t("c_" + c) },
      h("input", { type: "radio", name: "color", checked: note.color === c, "aria-label": t("c_" + c),
        onchange: () => { note.color = c; dialog.dataset.color = c; changed(false); } }),
      h("span", {}, icon("check", 16)))));
}

function labelPanel() {
  const names = [...new Set([...note.labels, ...store.labels()])].sort((a, b) => a.localeCompare(b));
  const add = h("input", {
    type: "text", class: "label-input", placeholder: t("addLabel"), "aria-label": t("addLabel"), dir: "auto", maxlength: 40, enterkeyhint: "done",
    onkeydown: (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      const name = add.value.trim();
      if (name && !note.labels.includes(name)) note.labels.push(name);
      changed(false); renderChips();
      panelEl.replaceChildren(labelPanel()); panelEl.querySelector(".label-input").focus();
    },
  });
  return h("div", { class: "label-panel" }, names.map((l) => h("label", { class: "label-option" },
    h("input", { type: "checkbox", checked: note.labels.includes(l), onchange: (e) => {
      note.labels = e.target.checked ? [...note.labels, l] : note.labels.filter((x) => x !== l); changed(false); renderChips();
    } }), h("span", { dir: "auto" }, labelText(l)))), add);
}
