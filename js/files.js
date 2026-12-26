// Photos and files: adding, resizing, loading on demand, downloading.
import { attachmentPath, randomCode } from "./format.js";
import { h } from "./dom.js";

export const MAX_SIZE = 25 * 1024 * 1024;
const MAX_SIDE = 2048;
const RESIZE_ABOVE = 1.5 * 1024 * 1024;
// Only plain bitmap formats are ever shown. SVG and HTML are download only.
const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp" };

const extension = (name) => (name.match(/\.([A-Za-z0-9]{1,8})$/)?.[1] ?? "").toLowerCase();
export const isImage = (a) => Object.hasOwn(IMAGE_TYPES, extension(a.file));

export function safeFileName(name) {
  const ext = extension(name);
  const stem = (ext ? name.slice(0, -ext.length - 1) : name).normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "file";
  return `${randomCode(6)}-${stem}${ext ? `.${ext}` : ""}`;
}

async function measure(blob) {
  const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
  return bitmap;
}

// Returns { blob, name, width, height }. Photos larger than needed are made smaller.
export async function prepareImage(file, keepOriginal) {
  let bitmap;
  try { bitmap = await measure(file); } catch { return { blob: file, name: file.name }; } // not readable here, for example HEIC
  const { width, height } = bitmap;
  const asIs = { blob: file, name: file.name, width, height };
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    if (keepOriginal || file.type === "image/gif" || (scale === 1 && file.size <= RESIZE_ABOVE && Object.hasOwn(IMAGE_TYPES, extension(file.name)))) return asIs;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const type = file.type === "image/png" || file.type === "image/webp" ? "image/webp" : "image/jpeg";
    const blob = await new Promise((r) => canvas.toBlob(r, type, 0.86));
    if (!blob || (blob.size >= file.size && scale === 1)) return asIs;
    const ext = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png" }[blob.type];
    return { blob, name: file.name.replace(/\.[^.]*$/, "") + `.${ext}`, width: canvas.width, height: canvas.height };
  } finally { bitmap.close(); }
}

// Adds files to a note. Reports each rejected file through onError(code, name).
export async function addFiles(store, note, files, { keepOriginal = false, onError = () => {} } = {}) {
  let added = 0;
  for (const file of files) {
    const name = file.name || `file-${randomCode(4)}`;
    let ready = { blob: file, name };
    if (file.type.startsWith("image/") && file.type !== "image/svg+xml") {
      ready = await prepareImage(file.name ? file : new File([file], `photo.${file.type.split("/")[1]}`, { type: file.type }), keepOriginal);
    }
    if (ready.blob.size > MAX_SIZE) { onError("tooBig", name); continue; }
    // Copy the bytes now: some phones take the picked file away later.
    let bytes;
    try { bytes = await ready.blob.arrayBuffer(); } catch { onError("unreadable", name); continue; }
    const attachment = { file: safeFileName(ready.name), name: ready.name, type: ready.blob.type || "application/octet-stream", size: ready.blob.size };
    if (ready.width) Object.assign(attachment, { width: ready.width, height: ready.height });
    if (!/^[\w.+-]+\/[\w.+-]+$/.test(attachment.type)) attachment.type = "application/octet-stream";
    const path = attachmentPath(note.id, attachment);
    try { await store.putFile({ path, noteId: note.id, state: "pending", blob: new Blob([bytes], { type: attachment.type }) }); }
    catch { onError("noSpace", name); continue; }
    note.attachments.push(attachment);
    added++;
  }
  return added;
}

// Removes a file from a note. Returns a function that brings it back.
export async function removeAttachment(store, note, attachment) {
  const path = attachmentPath(note.id, attachment);
  const index = note.attachments.indexOf(attachment);
  const before = await store.getFile(path);
  note.attachments.splice(index, 1);
  await store.putFile({ ...(before ?? { path, noteId: note.id }), error: undefined, state: "delete", removedAt: Date.now() });
  return async () => {
    note.attachments.splice(Math.min(index, note.attachments.length), 0, attachment);
    if (before) await store.putFile(before); else await store.removeFile(path);
  };
}

export class FileLoader {
  busy = new Map();
  urls = new Map();
  constructor(store, api) { this.store = store; this.api = api; }

  async blob(noteId, a) {
    const path = attachmentPath(noteId, a);
    const local = await this.store.getFile(path);
    if (local?.blob) return local.blob;
    if (!this.busy.has(path)) {
      this.busy.set(path, (async () => {
        const blob = await this.api.getFile(path);
        // A full disk must not stop the file from being shown.
        await this.store.putFile({ path, noteId, state: "cached", blob }).catch(() => {});
        return blob;
      })().finally(() => this.busy.delete(path)));
    }
    return this.busy.get(path);
  }

  async imageUrl(noteId, a) {
    const path = attachmentPath(noteId, a);
    if (!this.urls.has(path)) {
      const blob = await this.blob(noteId, a);
      if (!this.urls.has(path)) this.urls.set(path, URL.createObjectURL(new Blob([blob], { type: IMAGE_TYPES[extension(a.file)] })));
    }
    return this.urls.get(path);
  }

  async download(noteId, a) { saveBlob(await this.blob(noteId, a), a.name); }
}

// Always saved, never opened: the neutral type stops browsers from showing HTML or SVG.
export function saveBlob(blob, name) {
  const url = URL.createObjectURL(new Blob([blob], { type: "application/octet-stream" }));
  const link = h("a", { href: url, download: name.replace(/[/\\\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, "_") });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
