// Keeps the local store and the GitHub repository the same.
// Everything runs in one queue: pull first, then upload one file at a time.
import { ApiError } from "./github.js";
import { parseNote, serializeNote, sameContent, gitBlobSha, newId, notePath, attachmentPath,
  CONFLICT_LABEL, FORMAT_MARK, FORMAT_README } from "./format.js";

const LAG = 60000;         // GitHub may briefly show the state before our last upload
const UNDO_TIME = 10000;   // removed files wait this long so Undo can work
const FATAL = new Set(["auth", "forbidden", "notfound", "public"]);

export class Sync {
  state = "syncing";       // idle, syncing, offline, error. Nothing is "saved" before the first check
  error = null;
  progress = null;         // { done, total } while downloading many notes
  uploads = new Map();     // attachment path -> 0..1
  lastSync = 0;
  failures = 0;
  timer = null;
  running = null;
  checked = false;
  stopped = false;

  constructor({ api, store, gap = 1000, debounce = 4000, maxWait = 30000, now = () => Date.now(),
    online = () => navigator.onLine, lock = (fn) => fn(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    Object.assign(this, { api, store, gap, debounce, maxWait, now, online, lock, sleep });
    this.listeners = new Set();
    this.off = store.on("edit", () => { this.editedAt ??= this.now(); this.schedule(this.debounce); this.notify(); });
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  notify() { this.listeners.forEach((fn) => fn(this)); }
  set(state, error = null) { this.state = state; this.error = error; this.notify(); }

  // What the status label shows.
  get label() {
    if (this.state === "offline" || this.state === "error") return this.state;
    return this.state === "syncing" || this.store.pending() ? "syncing" : "saved";
  }

  stop() { this.stopped = true; clearTimeout(this.timer); this.off(); this.listeners.clear(); }

  schedule(delay) {
    if (this.stopped || (this.error && FATAL.has(this.error.kind))) return;
    if (this.error?.kind === "rate") delay = Math.max(delay, this.error.retryAt - this.now());
    else if (this.editedAt) delay = Math.min(delay, Math.max(0, this.editedAt + this.maxWait - this.now()));
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.sync(), Math.min(delay, 2 ** 31 - 1));
  }

  sync({ force = false } = {}) {
    if (this.stopped) return Promise.resolve();
    if (this.running) { this.again = true; return this.running; }
    if (!force && this.error?.kind === "rate" && this.error.retryAt > this.now()) return Promise.resolve();
    clearTimeout(this.timer);
    this.editedAt = null;
    this.running = Promise.resolve(this.lock(() => this.run())).finally(() => {
      this.running = null;
      if (this.again) { this.again = false; this.schedule(Math.min(this.debounce, 1000)); }
    });
    return this.running;
  }

  async run() {
    if (!this.online()) { this.set("offline"); return; }
    this.set("syncing");
    try {
      if (!this.checked) {
        const repo = await this.api.getRepo();
        if (!repo.private) throw new ApiError("public");
        this.checked = true;
      }
      for (let attempt = 0; ; attempt++) {
        try { await this.pull(attempt > 0); await this.push(); break; }
        catch (e) {
          if (e.kind !== "conflict" || attempt >= 4) throw e;
          await this.sleep(this.gap * (attempt + 1));
        }
      }
      this.failures = 0;
      this.lastSync = this.now();
      await this.store.setMeta("lastSync", this.lastSync);
      const failed = [...this.store.files.values()].find((f) => f.error);
      if (failed) this.set("error", new ApiError("file", { detail: failed.error }));
      else this.set("idle");
      if ([...this.store.files.values()].some((f) => f.state === "delete")) this.schedule(UNDO_TIME);
      else if (this.store.all().some((r) => r.deleted || (r.dirty && !this.hasFailedFile(r)))) this.schedule(this.debounce);
      else if (this.stale) { this.stale = false; this.schedule(LAG); }
    } catch (e) {
      if (this.stopped) return;
      const error = e instanceof ApiError ? e : new ApiError("other", { detail: e?.message });
      this.failures++;
      this.set(error.kind === "offline" ? "offline" : "error", error);
      const backoff = Math.min(300000, 5000 * 2 ** this.failures);
      if (error.kind === "rate") this.schedule(error.retryAt - this.now());
      else if (!FATAL.has(error.kind)) this.schedule(backoff);
    } finally {
      this.progress = null;
      this.uploads.clear();
    }
  }

  /* Pull */

  async pull(force) {
    const { store, api } = this;
    const tree = await api.getTree(force ? null : await store.getMeta("etag"));
    if (tree.notModified) return;
    if (tree.empty) {
      // The repository lost its content. Upload everything again rather than delete it here.
      for (const rec of store.all()) if (rec.baseSha && !rec.deleted) await store.put({ ...rec, baseSha: null, sentSha: null, dirty: true, dirtyAt: this.now() });
      await this.writeReadme([]);
      return;
    }
    const remote = new Map();
    for (const e of tree.entries) {
      const m = e.type === "blob" && e.path.match(/^notes\/([^/]+)\.md$/);
      if (m) remote.set(m[1], e.sha);
    }
    const gone = (await store.getMeta("gone")) ?? {};
    let stale = false;
    const jobs = [];
    for (const [id, sha] of remote) {
      const rec = store.get(id);
      if (!rec) {
        if (gone[id]?.sha === sha && this.now() - gone[id].at < LAG) stale = true;
        else jobs.push([id, sha]);
      } else if (rec.baseSha === sha) continue;
      else if (rec.sentSha === sha) await this.confirm(rec, sha); // our own upload whose answer was lost
      else if (rec.oldShas?.includes(sha) && this.now() - rec.pushedAt < LAG) stale = true;
      else jobs.push([id, sha]);
    }
    await this.download(jobs);

    if (!tree.partial) for (const rec of store.all()) {
      if (remote.has(rec.id) || rec.deleted) continue;
      if (!rec.baseSha) continue;                                   // new here, not sent yet
      if (this.now() - rec.pushedAt < LAG) { stale = true; continue; }
      if (rec.dirty) await store.put({ ...rec, baseSha: null, sentSha: null }); // deleted there, edited here: keep it
      else await store.remove(rec.id, "replaced");
    }
    await this.writeReadme(tree.entries);
    this.stale = stale;
    await store.setMeta("etag", stale ? null : tree.etag);
  }

  async download(jobs) {
    if (!jobs.length) return;
    let next = 0;
    this.progress = { done: 0, total: jobs.length };
    this.notify();
    const worker = async () => {
      while (next < jobs.length && !this.stopped) {
        const [id, sha] = jobs[next++];
        await this.applyRemote(id, sha, await this.api.getBlobText(sha));
        this.progress.done++;
        this.notify();
      }
    };
    const results = await Promise.allSettled([worker(), worker(), worker(), worker()]);
    this.progress = null;
    const failed = results.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
  }

  // Takes a version from GitHub without ever dropping a local edit.
  async applyRemote(id, sha, text) {
    const { store } = this;
    const theirs = parseNote(text, id);
    const rec = store.get(id);
    const clean = { id, note: theirs, baseSha: sha, dirty: false, deleted: false, rev: (rec?.rev ?? 0) + 1, sentSha: null };
    if (!rec) { await store.put(clean); return; }
    if (rec.dirty && !rec.deleted) {
      if (sameContent(rec.note, theirs)) { await store.put({ ...rec, baseSha: sha, dirty: this.hasFailedFile(rec), dirtyAt: undefined }); return; }
      const copyId = newId();
      const copy = structuredClone(rec.note);
      copy.id = copyId;
      if (!copy.labels.includes(CONFLICT_LABEL)) copy.labels.push(CONFLICT_LABEL);
      copy.attachments = copy.attachments.map((a) => ({ ...a, from: a.from || id })); // the files stay where they are
      const kept = { id: copyId, note: copy, baseSha: null, dirty: true, dirtyAt: this.now(), rev: 1 };
      await store.put([kept, clean], "conflict", { id, copyId });
      return;
    }
    // Not edited here, or deleted here but changed there: the changed version wins.
    await store.put(clean, "replaced", { id });
  }

  async confirm(rec, sha) {
    const unchanged = rec.rev === rec.sentRev && !rec.deleted;
    await this.store.put(Object.assign(rec, { baseSha: sha, sentSha: null, pushedAt: this.now(),
      dirty: unchanged ? this.hasFailedFile(rec) : rec.dirty, ...(unchanged && { dirtyAt: undefined }) }));
  }

  async writeReadme(entries) {
    if (await this.store.getMeta("readme")) return;
    const readme = entries.find((e) => e.path === "README.md");
    let path = "README.md", sha;
    if (readme) {
      const text = await this.api.getBlobText(readme.sha);
      if (text.includes(FORMAT_MARK)) { await this.store.setMeta("readme", true); return; }
      if (text.length < 200) sha = readme.sha;    // the one-line README GitHub creates
      else path = "NOTES-FORMAT.md";              // keep a README somebody wrote
    }
    if (!entries.some((e) => e.path === "NOTES-FORMAT.md")) await this.api.putFile(path, FORMAT_README, { sha, message: "Describe the notes format" });
    await this.store.setMeta("readme", true);
  }

  /* Push */

  hasFailedFile(rec) {
    return rec.note.attachments.some((a) => this.store.files.get(attachmentPath(rec.id, a))?.error);
  }

  async push() {
    const queue = this.store.all().filter((r) => r.dirty || r.deleted).sort((a, b) => (a.dirtyAt ?? 0) - (b.dirtyAt ?? 0)).map((r) => r.id);
    for (const id of queue) {
      if (this.stopped) return;
      const rec = this.store.get(id);
      if (rec?.deleted) await this.pushDelete(rec);
      else if (rec?.dirty) await this.pushNote(rec);
    }
    await this.pushFileDeletes();
  }

  async pushNote(first) {
    const { store, api } = this;
    const id = first.id;
    for (const a of [...first.note.attachments]) await this.pushFile(attachmentPath(id, a));
    const rec = store.get(id);
    if (!rec || rec.deleted) return;

    const files = rec.note.attachments.filter((a) => {
      const f = store.files.get(attachmentPath(id, a));
      return !(f?.error || f?.state === "pending"); // GitHub must never point to a missing file
    });
    const complete = files.length === rec.note.attachments.length;
    const rev = rec.rev;
    const text = serializeNote({ ...rec.note, attachments: files });
    const sha = await gitBlobSha(text);
    if (sha !== rec.baseSha) {
      await store.put(Object.assign(rec, { sentSha: sha, sentRev: rev })); // remembered in case the answer gets lost
      await this.wait();
      const newSha = await api.putFile(notePath(id), text, { sha: rec.baseSha, message: `${rec.baseSha ? "Update" : "Add"} note ${id}` });
      this.wroteAt = this.now();
      const now = store.get(id);
      if (!now) return;
      now.oldShas = [...(now.oldShas ?? []), now.baseSha].filter(Boolean).slice(-6);
      Object.assign(now, { baseSha: newSha, sentSha: null, pushedAt: this.now() });
    }
    const now = store.get(id);
    if (!now) return;
    now.dirty = now.rev !== rev || !complete;
    now.dirtyAt = now.dirty ? this.now() : undefined;
    await store.put(now);
  }

  async pushFile(path) {
    const { store, api } = this;
    const known = store.files.get(path);
    if (known?.state !== "pending" || known.error) return;
    const file = await store.getFile(path);
    if (!file?.blob) { await store.putFile({ ...known, error: "missing" }); return; }
    this.uploads.set(path, 0);
    this.notify();
    let error;
    try {
      await this.wait();
      await api.putFile(path, file.blob, { message: `Add file to note ${file.noteId}`,
        onProgress: (p) => { this.uploads.set(path, p); this.notify(); } });
    } catch (e) {
      // Names are unique, so "already exists" means an earlier upload arrived.
      const exists = e.kind === "conflict" && e.status === 422;
      if (!exists && e.kind !== "toolarge" && e.kind !== "other") throw e;
      if (!exists) error = e.kind;
    } finally { this.uploads.delete(path); this.wroteAt = this.now(); }
    const latest = await store.getFile(path);
    if (!latest) return;
    if (error) await store.putFile({ ...latest, error });
    else if (latest.state === "pending") await store.putFile({ ...latest, state: "cached", error: undefined });
    this.notify();
  }

  async pushDelete(rec) {
    const { store, api } = this;
    const { id, baseSha } = rec;
    if (baseSha) {
      await this.wait();
      try { await api.deleteFile(notePath(id), baseSha, `Delete note ${id}`); }
      catch (e) { if (e.kind !== "notfound") throw e; }
      this.wroteAt = this.now();
    }
    const paths = new Map((await api.listFolder(`attachments/${id}`)).map((f) => [f.path, f.sha]));
    for (const a of rec.note.attachments) if (!paths.has(attachmentPath(id, a))) paths.set(attachmentPath(id, a), null);
    for (const [path, sha] of paths) {
      if (store.fileInUse(path, id)) continue; // a conflict copy still shows it
      await this.deleteRemoteFile(path, sha);
      await store.removeFile(path);
    }
    const gone = Object.fromEntries(Object.entries((await store.getMeta("gone")) ?? {}).filter(([, g]) => this.now() - g.at < LAG));
    await store.setMeta("gone", { ...gone, [id]: { sha: baseSha, at: this.now() } });
    await store.remove(id);
  }

  async pushFileDeletes() {
    const { store } = this;
    for (const f of [...store.files.values()].filter((f) => f.state === "delete")) {
      if (this.now() - f.removedAt < UNDO_TIME || store.get(f.noteId)?.dirty) continue;
      if (store.fileInUse(f.path)) { await store.putFile({ ...(await store.getFile(f.path)), state: "cached" }); continue; }
      await this.deleteRemoteFile(f.path);
      await store.removeFile(f.path);
    }
  }

  async deleteRemoteFile(path, sha) {
    if (!sha) sha = (await this.api.listFolder(path))[0]?.sha;
    if (!sha) return;
    await this.wait();
    try { await this.api.deleteFile(path, sha, "Delete file"); } catch (e) { if (e.kind !== "notfound") throw e; }
    this.wroteAt = this.now();
  }

  // GitHub asks for at least a second between writes.
  async wait() {
    const rest = (this.wroteAt ?? 0) + this.gap - this.now();
    if (rest > 0) await this.sleep(rest);
  }
}
