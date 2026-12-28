import { h, noteDir } from "./dom.js";
import { icon } from "./icons.js";
import { t } from "./i18n.js";
import { CONFLICT_LABEL, attachmentPath, isEmptyNote } from "./format.js";
import { isImage } from "./files.js";

const MAX_ITEMS = 7;
const MAX_PARAGRAPHS = 12;
const AUTO_LOAD = 4 * 1024 * 1024; // bigger originals load only when the note is opened

export const labelText = (label) => label === CONFLICT_LABEL ? t("conflictCopy") : label;

// Photos load when their card comes near the screen.
let loader;
const seen = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { seen.unobserve(e.target); e.target.load(); }
}, { rootMargin: "400px" });

export function setLoader(next) { loader = next; }

function thumbnail(note, a) {
  const img = h("img", { alt: "" });
  const box = h("div", { class: "card-image" }, img);
  // Very tall photos are cropped in the grid, never in the open note.
  box.style.aspectRatio = a.width && a.height ? Math.max(a.width / a.height, 0.8) : 4 / 3;
  const path = attachmentPath(note.id, a);
  const fail = () => box.replaceChildren(icon("image", 24));
  img.onerror = fail;
  if (loader.urls.has(path)) img.src = loader.urls.get(path);
  else if ((a.size ?? 0) > AUTO_LOAD && !loader.store.files.get(path)?.hasBlob) fail();
  else { box.load = () => loader.imageUrl(note.id, a).then((url) => { img.src = url; }, fail); seen.observe(box); }
  return box;
}

export function renderCard(note) {
  const image = note.attachments.find(isImage);
  const files = note.attachments.filter((a) => !isImage(a));
  const body = [];
  if (note.title) body.push(h("h3", { class: "card-title", dir: "auto" }, note.title));
  let room = MAX_ITEMS;
  for (const block of note.blocks) {
    if (block.type === "text" && block.text.trim()) {
      body.push(h("div", { class: "card-text" }, block.text.trim().slice(0, 1500).split("\n").slice(0, MAX_PARAGRAPHS).map((p) => h("p", { dir: "auto" }, p.trim() ? p : "\u00a0"))));
    } else if (block.type === "list") {
      const filled = block.items.filter((i) => i.text.trim());
      const items = [...filled.filter((i) => !i.done), ...filled.filter((i) => i.done)];
      if (room) body.push(h("ul", { class: "card-list", role: "list" }, items.slice(0, room).map((i) =>
        h("li", { class: i.done ? "done" : "" }, h("span", { class: "tick" }, i.done && icon("check", 12)), h("span", { class: "item-text", dir: "auto" }, i.text)))));
      if (items.length > room) body.push(h("p", { class: "card-more" }, h("bdi", {}, t("more", items.length - room))));
      room = Math.max(0, room - items.length);
    }
  }
  for (const f of files.slice(0, 3)) body.push(h("p", { class: "card-file" }, icon("file", 16), h("bdi", {}, f.name)));
  if (files.length > 3) body.push(h("p", { class: "card-more" }, h("bdi", {}, t("more", files.length - 3))));
  if (isEmptyNote(note)) body.push(h("p", { class: "card-more" }, t("emptyNote")));
  if (note.labels.length) body.push(h("ul", { class: "chips", role: "list" }, note.labels.map((l) => h("li", { class: "chip", dir: "auto" }, labelText(l)))));
  return h("li", { class: "card", data: { color: note.color, id: note.id } },
    h("a", { class: "card-link", draggable: "false", href: `#note/${encodeURIComponent(note.id)}` }, image && thumbnail(note, image),
      body.length > 0 && h("div", { class: "card-body", dir: noteDir(note) }, body)));
}

// Packs cards of different heights while keeping reading and Tab order.
const ROW = 2;
export function layoutGrids() {
  for (const grid of document.querySelectorAll(".grid")) {
    const gap = parseFloat(getComputedStyle(grid).columnGap);
    const heights = [...grid.children].map((c) => c.firstElementChild.offsetHeight);
    [...grid.children].forEach((c, i) => { c.style.gridRowEnd = `span ${Math.ceil((heights[i] + gap) / ROW)}`; });
  }
}
