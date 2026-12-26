// All notes of the connected account: in memory for speed, saved to IndexedDB.
//
// A note record is { id, note, baseSha, dirty, deleted, rev, ... }.
//   baseSha  the version on GitHub this copy is based on (null = never sent)
//   dirty    has changes that are not on GitHub yet
//   deleted  deleted forever here, still to be deleted on GitHub
//   rev      counts local edits, to notice typing during an upload
import { attachmentPath } from "./format.js";

export class Store {
  recs = new Map();
  files = new Map();     // attachment info without the data, by path
  listeners = {};
  waiting = new Map();
  hay = new Map();

  constructor(db, { delay = 250 } = {}) { this.db = db; this.delay = delay; }

  async load() {
    for (const rec of await this.db.all("notes")) this.recs.set(rec.id, rec);
    for (const f of await this.db.all("files")) this.files.set(f.path, info(f));
    return this;
  }

  on(type, fn) { (this.listeners[type] ??= new Set()).add(fn); return () => this.listeners[type].delete(fn); }
  emit(type, detail = {}) { this.listeners[type]?.forEach((fn) => fn(detail)); }

  /* Notes */
  get(id) { return this.recs.get(id); }
  note(id) { const r = this.recs.get(id); return r && !r.deleted ? r.note : undefined; }
  all() { return [...this.recs.values()]; }
  notes() { return this.all().filter((r) => !r.deleted).map((r) => r.note); }
  pending() {
    return this.all().filter((r) => r.dirty || r.deleted).length + [...this.files.values()].filter((f) => f.state === "delete").length;
  }

  // An edit made by the person using the app.
  save(note, { touch = true } = {}) {
    if (touch) note.updated = new Date().toISOString();
    const rec = this.recs.get(note.id) ?? { id: note.id, baseSha: null, rev: 0 };
    Object.assign(rec, { note, dirty: true, deleted: false, rev: rec.rev + 1 });
    rec.dirtyAt ??= Date.now();
    this.recs.set(note.id, rec);
    this.persistSoon(rec.id);
    this.emit("change", { id: note.id, local: true });
    this.emit("edit", { id: note.id });
  }

  // Delete forever. Notes that never reached GitHub just disappear.
  async purge(id) {
    const rec = this.recs.get(id);
    if (!rec) return;
    if (!rec.baseSha && !rec.sentSha) {
      for (const a of rec.note.attachments) if (!this.fileInUse(attachmentPath(id, a), id)) await this.removeFile(attachmentPath(id, a));
      await this.remove(id);
    } else {
      Object.assign(rec, { deleted: true, rev: rec.rev + 1 });
      rec.dirtyAt ??= Date.now();
      await this.put(rec);
    }
    this.emit("edit", { id });
  }

  // Used by sync: stores records exactly as given. Memory and the open editor
  // change in one step, so nothing typed in between can land on an old version.
  async put(recs, event, detail) {
    recs = [recs].flat();
    for (const rec of recs) { this.recs.set(rec.id, rec); this.cancelWait(rec.id); }
    if (event) this.emit(event, detail);
    for (const rec of recs) {
      this.emit("change", { id: rec.id });
      await this.db.put("notes", rec);
      this.emit("persisted", { id: rec.id });
    }
  }
  async remove(id, event) {
    this.recs.delete(id); this.hay.delete(id);
    this.cancelWait(id);
    if (event) this.emit(event, { id });
    this.emit("change", { id });
    await this.db.delete("notes", id);
    this.emit("persisted", { id });
  }

  persistSoon(id) {
    if (this.waiting.has(id)) return;
    this.waiting.set(id, setTimeout(() => { this.waiting.delete(id); this.persist(id); }, this.delay));
  }
  cancelWait(id) { clearTimeout(this.waiting.get(id)); this.waiting.delete(id); }
  async persist(id) {
    const rec = this.recs.get(id);
    if (!rec) return;
    try { await this.db.put("notes", rec); this.emit("persisted", { id }); }
    catch (e) { this.emit("storage-error", { error: e }); }
  }
  async flush() {
    const ids = [...this.waiting.keys()];
    ids.forEach((id) => this.cancelWait(id));
    await Promise.all(ids.map((id) => this.persist(id)));
  }

  // Another tab saved this note.
  async reload(id) {
    const fresh = await this.db.get("notes", id);
    const mine = this.recs.get(id);
    if (!fresh) {
      if (mine && !this.waiting.has(id)) { this.recs.delete(id); this.emit("change", { id }); this.emit("replaced", { id }); }
      return;
    }
    if (mine && this.waiting.has(id)) { // keep what is being typed here
      Object.assign(mine, { baseSha: fresh.baseSha, sentSha: fresh.sentSha, oldShas: fresh.oldShas, pushedAt: fresh.pushedAt, rev: Math.max(mine.rev, fresh.rev) + 1 });
      return;
    }
    this.recs.set(id, fresh); this.hay.delete(id);
    this.emit("change", { id }); this.emit("replaced", { id });
  }

  // Catches up with another tab after this one was asleep.
  async refresh() {
    const saved = new Map((await this.db.all("notes")).map((r) => [r.id, r]));
    for (const id of new Set([...saved.keys(), ...this.recs.keys()])) {
      const a = saved.get(id), b = this.recs.get(id);
      if (a?.rev !== b?.rev || a?.baseSha !== b?.baseSha || a?.dirty !== b?.dirty) await this.reload(id);
    }
  }
  async reloadFile(path) {
    const f = await this.db.get("files", path);
    if (f) this.files.set(path, info(f)); else this.files.delete(path);
    this.emit("change", {});
  }

  /* Attachments. States: pending (to upload), cached (on GitHub too), delete (to delete there) */
  fileInUse(path, exceptId) {
    return this.all().some((r) => !r.deleted && r.id !== exceptId && r.note.attachments.some((a) => attachmentPath(r.id, a) === path));
  }
  async putFile(file) { this.files.set(file.path, info(file)); await this.db.put("files", file); this.emit("file", { path: file.path }); }
  getFile(path) { return this.db.get("files", path); }
  async removeFile(path) { this.files.delete(path); await this.db.delete("files", path); this.emit("file", { path }); }

  async getMeta(key) { return (await this.db.get("meta", key))?.value; }
  setMeta(key, value) { return this.db.put("meta", { key, value }); }

  /* Lists and search */
  labels() {
    const set = new Set();
    for (const n of this.notes()) if (n.status !== "trash") n.labels.forEach((l) => set.add(l));
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  haystack(rec) {
    const cached = this.hay.get(rec.id);
    if (cached && cached.note === rec.note && cached.rev === rec.rev) return cached.text;
    const n = rec.note;
    const text = fold([n.title, ...n.labels, ...n.attachments.map((a) => a.name),
      ...n.blocks.map((b) => b.type === "text" ? b.text : b.items.map((i) => i.text).join("\n"))].join("\n"));
    this.hay.set(rec.id, { note: n, rev: rec.rev, text });
    return text;
  }

  list({ view = "notes", label, query = "" }) {
    const words = fold(query).split(/\s+/).filter(Boolean);
    return this.all().filter((rec) => {
      if (rec.deleted) return false;
      const n = rec.note;
      if ((view === "trash") !== (n.status === "trash")) return false;
      if (view === "archive" && n.status !== "archived") return false;
      if (view === "notes" && !words.length && n.status !== "active") return false;
      if (view === "label" && !n.labels.includes(label)) return false;
      return !words.length || words.every((w) => this.haystack(rec).includes(w));
    }).map((r) => r.note).sort((a, b) => b.updated.localeCompare(a.updated));
  }
}

const info = ({ blob, ...rest }) => ({ ...rest, hasBlob: Boolean(blob) });

// Search ignores case, accents, Arabic vowel marks and common letter variants.
export const fold = (s) => s.toLocaleLowerCase().normalize("NFKD")
  .replace(/[\u0300-\u036f\u064b-\u065f\u0640\u0670]/g, "").replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه")
  .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660));
