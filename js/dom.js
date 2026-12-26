// Small DOM helper. Strings always become text nodes, so note content can
// never be interpreted as HTML.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = value;
    else if (key === "data") Object.assign(el.dataset, value);
    else if (key === "value" || key === "checked") el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  add(el, children);
  return el;
}

function add(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    el.append(child);
  }
}

// Direction of a note, from its first letter: title first, then content.
// Falls back to the interface direction while the note is empty.
export function noteDir(note) {
  const text = [note.title, ...note.blocks.map((b) => b.type === "text" ? b.text : b.items.map((i) => i.text).join(" "))].join(" ");
  const first = text.match(/\p{L}/u)?.[0];
  if (!first) return document.documentElement.dir;
  return /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(first) ? "rtl" : "ltr";
}

// Keeps the page behind an open panel from scrolling.
export function lockScroll(dialog, scrollers) {
  const guard = (e) => {
    const box = e.target.closest(scrollers);
    if (!box || box.scrollHeight <= box.clientHeight) e.preventDefault();
  };
  dialog.addEventListener("wheel", guard, { passive: false });
}
