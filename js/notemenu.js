// Options for one note, opened from the list by holding a card or right-clicking it.
import { h, lockScroll } from "./dom.js";
import { icon } from "./icons.js";
import { t } from "./i18n.js";
import { COLORS } from "./format.js";
import { ask } from "./dialogs.js";
import { rescueToast, toast } from "./toast.js";

const HOLD = 500, SLIP = 10;
const dialog = document.getElementById("note-menu");
lockScroll(dialog, ".note-menu");
dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
dialog.addEventListener("close", () => rescueToast(dialog));

// context(): { store, setStatus(id, status, message) }, or null before the app is ready
export function watchCards(root, context) {
  let press = null; // the finger or mouse button that is down on a card
  let held = false; // true from the menu opening until just after that finger lifts

  const release = () => { clearTimeout(press?.timer); press = null; };
  const show = (card, x, y) => {
    if (dialog.open || !context()) return;
    if (press) { held = true; clearTimeout(press.timer); }
    openNoteMenu(card.dataset.id, context(), x, y);
  };
  root.addEventListener("pointerdown", (e) => {
    release();
    held = false;
    const card = e.target.closest(".card");
    if (!card || e.button || !e.isPrimary || e.ctrlKey || e.metaKey || e.shiftKey) return;
    press = { x: e.clientX, y: e.clientY, timer: setTimeout(() => show(card, e.clientX, e.clientY), HOLD) };
  });
  addEventListener("pointermove", (e) => {
    if (press && !held && e.isPrimary && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLIP) release();
  });
  for (const type of ["pointerup", "pointercancel"]) addEventListener(type, () => { release(); if (held) setTimeout(() => { held = false; }, 80); });
  // Lifting the finger must not open the note or press what is now under it.
  addEventListener("click", (e) => { if (held) { held = false; e.preventDefault(); e.stopPropagation(); } }, true);
  // Right click, the menu key, and Android's own long press.
  addEventListener("contextmenu", (e) => {
    const card = e.target.closest?.(".card");
    if (held || card) e.preventDefault();
    if (card) show(card, e.clientX, e.clientY);
  });
}

function openNoteMenu(id, { store, setStatus }, x, y) {
  const note = store.note(id);
  if (!note) return;
  const change = (edit) => { const n = store.note(id); if (n) { edit(n); store.save(n, { touch: false }); } };
  const item = (name, text, run) => h("button", { class: "menu-item", type: "button", onclick: () => { dialog.close(); if (store.note(id)) run(); } },
    icon(name), h("span", {}, text));
  const status = (next, message) => () => setStatus(id, next, t(message));

  const items = note.status === "trash" ? [
    item("restore", t("restore"), status("active", "restored")),
    item("trash", t("deleteForever"), async () => {
      if (!await ask({ title: t("deleteOneTitle"), text: t("cannotUndo"), action: t("deleteForever") })) return;
      await store.purge(id);
      toast(t("deletedForever"));
    }),
  ] : [
    item("pin", t(note.pinned ? "unpin" : "pin"), () => change((n) => { n.pinned = !note.pinned; })),
    note.status === "archived"
      ? item("unarchive", t("fromArchive"), status("active", "unarchived"))
      : item("archive", t("toArchive"), status("archived", "archived")),
    item("trash", t("toTrash"), status("trash", "trashed")),
    h("div", { class: "swatches", role: "radiogroup", "aria-label": t("color") }, COLORS.map((c) =>
      h("label", { class: "swatch", data: { color: c }, title: t("c_" + c) },
        h("input", { type: "radio", name: "menu-color", checked: note.color === c, "aria-label": t("c_" + c),
          onchange: () => change((n) => { n.color = c; }) }),
        h("span", {}, icon("check", 16))))),
  ];
  const name = note.title || note.blocks.map((b) => b.type === "text" ? b.text.trim() : b.items[0]?.text).find(Boolean) || t("emptyNote");
  dialog.setAttribute("aria-label", `${t("actions")}: ${name.slice(0, 80)}`);
  dialog.replaceChildren(h("div", { class: "note-menu-body" }, h("p", { class: "note-menu-title", dir: "auto" }, name.slice(0, 120)), items));
  dialog.showModal();

  // Beside the pointer on wide screens, a sheet at the bottom on phones.
  const wide = matchMedia("(min-width: 720px)").matches;
  dialog.style.left = wide ? `${Math.max(8, Math.min(x, document.documentElement.clientWidth - dialog.offsetWidth - 8))}px` : "";
  dialog.style.top = wide ? `${Math.max(8, Math.min(y, innerHeight - dialog.offsetHeight - 8))}px` : "";
}
