import { test, ok, equal } from "./harness.js";
import { FakeGitHub, fakeXhr, reply } from "./fake-github.js";
import { MemoryDb } from "../js/db.js";
import { Store } from "../js/store.js";
import { GitHub } from "../js/github.js";
import { Sync } from "../js/sync.js";
import { serializeNote, parseNote, CONFLICT_LABEL } from "../js/format.js";
import { addFiles, removeAttachment, FileLoader } from "../js/files.js";

const note = (id, text, more = {}) => ({ id, title: id, color: "none", pinned: false, labels: [], status: "active",
  created: "2026-01-01T00:00:00.000Z", updated: "2026-01-01T00:00:00.000Z", attachments: [], blocks: text ? [{ type: "text", text }] : [], ...more });
const body = (n) => n.blocks.map((b) => b.text).join("|");

async function device(fake, { db = new MemoryDb(), online = () => true } = {}) {
  const store = await new Store(db, { delay: 0 }).load();
  const api = new GitHub({ owner: "tester", repo: "notes-data", branch: "main", token: fake.token }, { fetch: fake.fetch, xhr: fakeXhr(fake) });
  const clock = { t: Date.now() };
  const sync = new Sync({ api, store, gap: 0, online, now: () => clock.t, sleep: async () => {} });
  const schedule = sync.schedule;
  sync.delays = [];
  sync.schedule = (d) => { sync.delays.push(d); }; // tests decide when to sync
  sync.realSchedule = schedule;
  return { store, sync, api, db, clock, write: (id, text, more) => { const old = store.note(id); store.save(old ? Object.assign(old, { blocks: [{ type: "text", text }] }, more) : note(id, text, more)); } };
}
const writes = (fake) => fake.log.filter((l) => !l.startsWith("GET"));

test("sync: first note in an empty repository", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  a.write("n1", "hello");
  equal(a.sync.label, "syncing");
  await a.sync.sync();
  equal(a.sync.label, "saved", String(a.sync.error));
  equal(fake.notePaths(), ["notes/n1.md"]);
  ok(fake.text("README.md").includes("## A note"));
  equal(body(parseNote(fake.text("notes/n1.md"), "n1")), "hello");
});
test("sync: a second device receives notes and edits", async () => {
  const fake = new FakeGitHub(), a = await device(fake), b = await device(fake);
  a.write("n1", "one"); await a.sync.sync(); await b.sync.sync();
  equal(body(b.store.note("n1")), "one");
  b.write("n1", "two"); await b.sync.sync(); await a.sync.sync();
  equal(body(a.store.note("n1")), "two");
  equal(a.store.all().length, 1);
});
test("sync: only changed files are downloaded, and nothing when unchanged", async () => {
  const fake = new FakeGitHub(), a = await device(fake), b = await device(fake);
  for (const id of ["n1", "n2", "n3"]) a.write(id, id);
  await a.sync.sync(); await b.sync.sync();
  fake.log.length = 0; await b.sync.sync();
  equal(fake.log, ["GET /git/trees/main?recursive=1"]);
  await fake.edit("notes/n2.md", serializeNote(note("n2", "changed by Claude")));
  fake.log.length = 0; await b.sync.sync();
  equal(fake.log.filter((l) => l.includes("/git/blobs/")).length, 1);
  equal(body(b.store.note("n2")), "changed by Claude");
});
test("sync: uploads go one at a time and send the last known SHA", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  fake.delay = 2;
  for (let i = 0; i < 6; i++) a.write(`n${i}`, "x");
  await Promise.all([a.sync.sync(), a.sync.sync(), a.sync.sync()]);
  equal(fake.maxWriting, 1);
  const before = a.store.get("n0").baseSha;
  equal(before, fake.files.get("notes/n0.md").sha);
});
test("sync: conflict keeps both versions and labels the local one", async () => {
  const fake = new FakeGitHub(), a = await device(fake), b = await device(fake);
  a.write("n1", "start"); await a.sync.sync(); await b.sync.sync();
  a.write("n1", "from A"); b.write("n1", "from B");
  const seen = []; b.store.on("conflict", (e) => seen.push(e));
  await a.sync.sync(); await b.sync.sync(); await a.sync.sync();
  for (const d of [a, b]) {
    const all = d.store.notes();
    equal(all.map(body).sort(), ["from A", "from B"]);
    equal(body(all.find((n) => n.labels.includes(CONFLICT_LABEL))), "from B");
    equal(body(d.store.note("n1")), "from A");
    equal(d.sync.label, "saved");
  }
  equal(seen.length, 1);
});
test("sync: change between pull and upload is caught by the SHA check", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  a.write("n1", "start"); await a.sync.sync();
  a.write("n1", "mine");
  let done = false;
  fake.failures.push((m, p) => { if (m === "PUT" && p.includes("n1") && !done) { done = true; const text = serializeNote(note("n1", "theirs"));
    const bytes = new TextEncoder().encode(text); fake.files.set("notes/n1.md", { sha: "f".repeat(40), bytes }); fake.blobs.set("f".repeat(40), bytes); fake.commits++; } });
  await a.sync.sync();
  equal(a.sync.label, "saved", String(a.sync.error));
  equal(a.store.notes().map(body).sort(), ["mine", "theirs"]);
  equal(fake.notePaths().length, 2);
});
test("sync: same edit on both sides is not a conflict", async () => {
  const fake = new FakeGitHub(), a = await device(fake), b = await device(fake);
  a.write("n1", "start"); await a.sync.sync(); await b.sync.sync();
  a.write("n1", "same"); b.write("n1", "same");
  await a.sync.sync(); await b.sync.sync();
  equal(b.store.all().length, 1);
  equal(b.sync.label, "saved");
});
test("sync: lost answer after a successful upload makes no conflict copy", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  a.write("n1", "start"); await a.sync.sync();
  a.write("n1", "second");
  let lost = false;
  fake.failures.push((m, p) => { if (m === "PUT" && p.includes("n1") && !lost) { lost = true; return "lose-answer"; } });
  await a.sync.sync();
  equal(a.sync.label, "offline");
  a.write("n1", "third");
  await a.sync.sync();
  equal(a.store.notes().map(body), ["third"]);
  equal(body(parseNote(fake.text("notes/n1.md"), "n1")), "third");
});
test("sync: typing during an upload is not lost or marked saved", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  a.write("n1", "one");
  fake.failures.push((m, p) => { if (m === "PUT" && p.includes("n1") && a.store.get("n1").rev === 1) a.write("n1", "one two"); });
  await a.sync.sync();
  equal(a.sync.label, "syncing");
  await a.sync.sync();
  equal(body(parseNote(fake.text("notes/n1.md"), "n1")), "one two");
  equal(a.sync.label, "saved");
});
test("sync: typing in the instant a remote version arrives becomes a conflict, not a loss", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  a.write("n1", "start"); await a.sync.sync();
  await fake.edit("notes/n1.md", serializeNote(note("n1", "remote")));
  const put = a.db.put.bind(a.db);
  let typed = false;
  a.store.on("replaced", () => { open = a.store.note("n1"); });
  let open = a.store.note("n1");
  a.db.put = async (s, v) => { await put(s, v); if (s === "notes" && !typed && v.baseSha === fake.files.get("notes/n1.md").sha) { typed = true; open.blocks = [{ type: "text", text: `${body(open)} plus typing` }]; a.store.save(open); } };
  await a.sync.sync(); await a.sync.sync();
  equal(body(parseNote(fake.text("notes/n1.md"), "n1")), "remote plus typing");
});
test("sync: offline edits wait and are sent later", async () => {
  let online = false;
  const fake = new FakeGitHub(), a = await device(fake, { online: () => online });
  a.write("n1", "offline"); await a.sync.sync();
  equal([a.sync.label, fake.log.length], ["offline", 0]);
  online = true; await a.sync.sync();
  equal([a.sync.label, fake.notePaths().length], ["saved", 1]);
});
test("sync: unsent edits survive closing the app", async () => {
  const fake = new FakeGitHub(), a = await device(fake, { online: () => false });
  a.write("n1", "keep me"); await a.store.flush();
  const again = await device(fake, { db: a.db });
  equal(again.store.pending(), 1);
  await again.sync.sync();
  equal(body(parseNote(fake.text("notes/n1.md"), "n1")), "keep me");
});
test("sync: note deleted elsewhere disappears, unless it was edited here", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  a.write("n1", "one"); a.write("n2", "two"); await a.sync.sync();
  a.clock.t += 120000;
  fake.remove("notes/n1.md"); fake.remove("notes/n2.md");
  a.write("n2", "two edited");
  await a.sync.sync();
  equal(a.store.notes().map(body), ["two edited"]);
  equal(fake.notePaths(), ["notes/n2.md"]);
});
test("sync: delete forever removes the note and its files", async () => {
  const fake = new FakeGitHub(), a = await device(fake), b = await device(fake);
  const n = note("n1", "x"); await addFiles(a.store, n, [new File(["pdf"], "a.pdf")]); a.store.save(n);
  await a.sync.sync(); await b.sync.sync();
  equal(fake.files.size, 3);
  b.clock.t += 120000;
  await a.store.purge("n1"); await a.sync.sync(); await b.sync.sync();
  equal([...fake.files.keys()], ["README.md"]);
  equal([a.store.all().length, b.store.all().length, a.sync.label], [0, 0, "saved"]);
});
test("sync: note deleted here but changed elsewhere comes back", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  a.write("n1", "x"); await a.sync.sync();
  await a.store.purge("n1");
  await fake.edit("notes/n1.md", serializeNote(note("n1", "newer")));
  await a.sync.sync();
  equal(body(a.store.note("n1")), "newer");
});
test("sync: an old listing right after an upload does not undo it", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  a.write("n1", "old"); await a.sync.sync();
  const before = new Map(fake.files);
  a.write("n1", "new"); a.write("n2", "brand new"); await a.sync.sync();
  fake.staleTree = before; fake.commits++;
  await a.sync.sync();
  equal(a.store.notes().map(body).sort(), ["brand new", "new"]);
  fake.staleTree = null;
  await a.sync.sync();
  equal([a.sync.label, a.store.all().length], ["saved", 2]);
});
test("sync: a repository that lost its content is filled again, not copied as empty", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  a.write("n1", "x"); await a.sync.sync();
  a.clock.t += 120000;
  fake.files.clear(); fake.empty = true; fake.commits++;
  await a.sync.sync();
  equal([a.store.notes().length, fake.notePaths().length], [1, 1]);
});
test("sync: a shortened file list never deletes local notes", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  a.write("n1", "x"); await a.sync.sync();
  a.clock.t += 120000;
  fake.files.delete("notes/n1.md"); fake.truncated = true; fake.commits++;
  a.api.getTree = async () => ({ entries: [], etag: "x", partial: true });
  await a.sync.sync();
  equal(a.store.notes().length, 1);
});
test("errors: expired token stops syncing and keeps changes", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  a.write("n1", "x"); fake.token = "other";
  await a.sync.sync();
  equal([a.sync.label, a.sync.error.kind, a.store.pending()], ["error", "auth", 1]);
  a.sync.timer = null; a.sync.realSchedule(0);
  equal(a.sync.timer, null, "no automatic retry with a bad token");
  fake.token = "github_pat_test_0123456789";
  await a.sync.sync();
  equal(a.sync.label, "saved");
});
test("errors: rate limit waits until the time GitHub gives", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  a.write("n1", "x");
  const reset = Math.floor(a.clock.t / 1000) + 600;
  fake.failures.push(() => reply(403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) }));
  await a.sync.sync();
  equal(a.sync.error.kind, "rate");
  ok(a.sync.delays.at(-1) > 590000);
  const count = fake.log.length; await a.sync.sync();
  equal(fake.log.length, count, "no request while limited");
  fake.failures.length = 0; a.clock.t += 700000; await a.sync.sync();
  equal(a.sync.label, "saved");
});
test("errors: secondary limit, server trouble and lost connection retry later", async () => {
  for (const [res, kind] of [[reply(429, { message: "slow" }, { "retry-after": "30" }), "rate"], [reply(502, {}), "server"], ["drop", "offline"]]) {
    const fake = new FakeGitHub(), a = await device(fake);
    a.write("n1", "x"); fake.failures.push(() => res);
    await a.sync.sync();
    equal(a.sync.error.kind, kind); ok(a.sync.delays.at(-1) >= 9000);
    equal(a.store.pending(), 1);
  }
});
test("errors: a repository made public stops syncing", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  fake.private = false; a.write("n1", "secret"); await a.sync.sync();
  equal([a.sync.error.kind, writes(fake).length], ["public", 0]);
});
test("errors: token without write access", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  await fake.edit("README.md", "x".repeat(300)); fake.canWrite = false;
  a.write("n1", "x"); await a.sync.sync();
  equal(a.sync.error.kind, "forbidden");
});
test("queue: edits are grouped, but never wait longer than the limit", async () => {
  const fake = new FakeGitHub(), a = await device(fake);
  const s = a.sync; s.schedule = s.realSchedule;
  const set = globalThis.setTimeout; const delays = [];
  globalThis.setTimeout = (fn, d) => { delays.push(d); return 0; };
  try { a.write("n1", "a"); s.schedule(4000); a.clock.t += 28000; s.schedule(4000); a.clock.t += 5000; s.schedule(4000); } finally { globalThis.setTimeout = set; }
  equal(delays.slice(-3), [4000, 2000, 0]);
  s.stop();
});

test("files: uploaded before the note, downloaded on demand", async () => {
  const fake = new FakeGitHub(), a = await device(fake), b = await device(fake);
  const n = note("n1", "x"); await addFiles(a.store, n, [new File(["hello pdf"], "عقد الإيجار.PDF", { type: "application/pdf" })]);
  a.store.save(n); await a.sync.sync();
  const puts = fake.log.filter((l) => l.startsWith("PUT")).map((l) => l.split("/")[2]);
  ok(puts.indexOf("attachments") < puts.indexOf("notes"));
  await b.sync.sync();
  const [att] = b.store.note("n1").attachments;
  equal(att.name, "عقد الإيجار.PDF"); ok(/^[a-z0-9]{6}-file\.pdf$/.test(att.file), att.file);
  ok(!fake.log.some((l) => l.startsWith("GET /contents/attachments")));
  const loader = new FileLoader(b.store, b.api);
  equal(await (await loader.blob("n1", att)).text(), "hello pdf");
  fake.online = false;
  equal(await (await loader.blob("n1", att)).text(), "hello pdf");
});
test("files: over 25 MB is refused with a message", async () => {
  const fake = new FakeGitHub(), a = await device(fake), n = note("n1", ""), errors = [];
  const big = new File([new Uint8Array(25 * 1024 * 1024 + 1)], "big.zip"), edge = new File([new Uint8Array(25 * 1024 * 1024)], "edge.zip");
  equal(await addFiles(a.store, n, [big, edge], { onError: (c, name) => errors.push([c, name]) }), 1);
  equal(errors, [["tooBig", "big.zip"]]);
});
test("files: a refused upload is never referenced on GitHub, and can be retried", async () => {
  const fake = new FakeGitHub(), a = await device(fake), n = note("n1", "text");
  await addFiles(a.store, n, [new File(["x"], "a.zip")]); a.store.save(n);
  fake.failures.push((m, p) => m === "PUT" && p.includes("attachments") ? reply(422, { message: "Sorry, the file is too large" }) : undefined);
  await a.sync.sync();
  equal([a.sync.label, a.sync.error.kind], ["error", "file"]);
  equal(parseNote(fake.text("notes/n1.md"), "n1").attachments, []);
  equal(a.store.note("n1").attachments.length, 1);
  fake.log.length = 0; await a.sync.sync();
  equal(writes(fake), [], "no endless retry");
  fake.failures.length = 0;
  const path = [...a.store.files.keys()][0];
  await a.store.putFile({ ...(await a.store.getFile(path)), error: undefined }); a.store.save(a.store.note("n1"));
  await a.sync.sync();
  equal([a.sync.label, parseNote(fake.text("notes/n1.md"), "n1").attachments.length], ["saved", 1]);
});
test("files: removing waits for undo, then deletes on GitHub", async () => {
  const fake = new FakeGitHub(), a = await device(fake), n = note("n1", "text");
  await addFiles(a.store, n, [new File(["x"], "a.zip"), new File(["y"], "b.zip")]); a.store.save(n); await a.sync.sync();
  const undo = await removeAttachment(a.store, n, n.attachments[0]); a.store.save(n);
  await a.sync.sync();
  equal(fake.files.size, 4, "still there during undo");
  await undo(); a.store.save(n); a.clock.t += 20000; await a.sync.sync();
  equal(fake.files.size, 4);
  equal(n.attachments.map((x) => x.name), ["a.zip", "b.zip"]);
  await removeAttachment(a.store, n, n.attachments[0]); a.store.save(n); a.clock.t += 20000; await a.sync.sync(); await a.sync.sync();
  equal(fake.files.size, 3); equal(a.sync.label, "saved");
});
test("files: a conflict copy keeps its files, also after the original is deleted", async () => {
  const fake = new FakeGitHub(), a = await device(fake), b = await device(fake);
  const n = note("n1", "start"); await addFiles(a.store, n, [new File(["photo"], "p.zip")]); a.store.save(n);
  await a.sync.sync(); await b.sync.sync();
  a.write("n1", "A"); b.write("n1", "B"); await a.sync.sync(); await b.sync.sync();
  const copy = b.store.notes().find((x) => x.id !== "n1");
  await b.store.purge("n1"); await b.sync.sync();
  const c = await device(fake); await c.sync.sync();
  equal(await (await new FileLoader(c.store, c.api).blob(copy.id, c.store.note(copy.id).attachments[0])).text(), "photo");
  await b.store.purge(copy.id); await b.sync.sync();
  equal([...fake.files.keys()], ["README.md"]);
});
test("tabs: an edit here keeps the version another tab just uploaded", async () => {
  const fake = new FakeGitHub(), a = await device(fake), b = await device(fake, { db: a.db });
  a.write("n1", "one"); await a.sync.sync(); await b.store.refresh();
  equal(body(b.store.note("n1")), "one");
  a.write("n1", "two"); await a.sync.sync();
  b.store.delay = 1000; b.write("n1", "one, tab b"); await b.store.reload("n1");
  equal(b.store.get("n1").baseSha, a.store.get("n1").baseSha);
  b.store.cancelWait("n1");
});
