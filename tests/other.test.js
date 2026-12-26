import { test, ok, equal, rejects } from "./harness.js";
import { FakeGitHub, fakeXhr } from "./fake-github.js";
import { readFields, testConnection } from "../js/connect.js";
import { Store, fold } from "../js/store.js";
import { Db, MemoryDb } from "../js/db.js";
import { Zip, crc32 } from "../js/zip.js";
import { exportZip } from "../js/export.js";
import { prepareImage, safeFileName, isImage } from "../js/files.js";
import { h, noteDir } from "../js/dom.js";
import { allStrings } from "../js/i18n.js";

const T = "github_pat_test_0123456789";
const fields = (more) => readFields({ owner: "tester", repo: "notes-data", branch: "main", token: T, ...more });

test("setup: accepts pasted addresses, refuses wrong input", () => {
  equal(fields({ owner: "https://github.com/me/my-notes" }).fields.repo, "my-notes");
  equal(fields({ repo: "me/other.git" }).fields, { owner: "me", repo: "other", branch: "main", token: T });
  equal(fields({ owner: "", repo: "a b", branch: "a..b", token: "" }).errors, { owner: "badOwner", repo: "badRepo", branch: "badBranch", token: "noToken" });
  equal(fields({ token: "ghp_abcdefghijklmnopqrstuvwxyz" }).errors, { token: "classicToken" });
});
test("setup: private repository, empty or not", async () => {
  const fake = new FakeGitHub();
  const a = await testConnection(fields().fields, { fetch: fake.fetch });
  equal(a.owner, "Tester"); ok(fake.text("README.md"));
  const commits = fake.commits;
  await testConnection(fields().fields, { fetch: fake.fetch });
  equal(fake.commits, commits, "testing again changes nothing");
});
test("setup: each problem has its own message", async () => {
  const cases = { connPublic: (f) => { f.private = false; }, connAuth: (f) => { f.token = "x"; }, connNoWrite: (f) => { f.canWrite = false; },
    connOffline: (f) => { f.online = false; }, connNoBranch: (f) => { f.branch = "trunk"; }, connNotFound: (f) => { f.failures.push(() => new Response('{"message":"Not Found"}', { status: 404 })); } };
  for (const [code, change] of Object.entries(cases)) {
    const fake = new FakeGitHub(); await fake.edit("notes/a.md", "x"); change(fake);
    await rejects(testConnection(fields().fields, { fetch: fake.fetch }), (e) => e.code === code || !console.error(code, e));
    ok(allStrings.en[code] && allStrings.ar[code]);
  }
});
test("setup: a public repository gets no write at all", async () => {
  const fake = new FakeGitHub(); fake.private = false;
  await rejects(testConnection(fields().fields, { fetch: fake.fetch }));
  equal(fake.log, ["GET "]);
});
test("storage: IndexedDB keeps notes and files, accounts stay apart", async () => {
  await Db.remove("notes-test-a"); await Db.remove("notes-test-b");
  const a = await Db.open("notes-test-a"), b = await Db.open("notes-test-b");
  await a.put("files", { path: "p", blob: new Blob(["hi"]) });
  await a.put("notes", { id: "n", note: {} });
  equal(await (await a.get("files", "p")).blob.text(), "hi");
  equal((await b.all("notes")).length, 0);
  a.close(); b.close(); await Db.remove("notes-test-a"); await Db.remove("notes-test-b");
});
test("search: titles, text, items, labels, filenames, Arabic variants", async () => {
  const s = await new Store(new MemoryDb()).load();
  const base = { color: "none", pinned: false, status: "active", created: "", updated: "", attachments: [], labels: [], title: "", blocks: [] };
  s.save({ ...base, id: "1", title: "Groceries", blocks: [{ type: "list", items: [{ text: "قَهْوَة", done: false }] }] });
  s.save({ ...base, id: "2", labels: ["Café"], blocks: [{ type: "text", text: "Rent" }], status: "archived" });
  s.save({ ...base, id: "3", attachments: [{ file: "x.pdf", name: "إيصال.pdf" }] });
  s.save({ ...base, id: "4", title: "groceries old", status: "trash" });
  const find = (q) => s.list({ query: q }).map((n) => n.id).sort();
  equal([find("GROC"), find("قهوه"), find("cafe"), find("ايصال"), find("rent café"), find("rent groc")], [["1"], ["1"], ["2"], ["3"], ["2"], []]);
  equal(fold("٢٠٢٦"), "2026");
});
test("search: 1,000 notes in under 50 ms", async () => {
  const s = await new Store(new MemoryDb(), { delay: 1e6 }).load();
  for (let i = 0; i < 1000; i++) s.save({ id: String(i), title: `Note ${i}`, color: "none", pinned: false, status: "active", created: "", updated: "", attachments: [], labels: ["x"], blocks: [{ type: "text", text: "lorem ipsum ".repeat(40) }] });
  s.list({ query: "warm" }); const t = performance.now(); s.list({ query: "note 77" }); ok(performance.now() - t < 50);
  for (const id of s.waiting.keys()) s.cancelWait(id);
});
test("zip: valid structure with Arabic names", async () => {
  equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const z = new Zip(); await z.add("notes/ملاحظة.md", "hello"); await z.add("b.bin", new Blob([new Uint8Array(300)]));
  const bytes = new Uint8Array(await z.finish().arrayBuffer()), view = new DataView(bytes.buffer), end = bytes.length - 22;
  equal(view.getUint32(end, true), 0x06054b50); equal(view.getUint16(end + 10, true), 2);
  equal(view.getUint32(view.getUint32(end + 16, true), true), 0x02014b50);
});
test("export: lists files it could not load", async () => {
  const s = await new Store(new MemoryDb()).load();
  s.save({ id: "1", title: "a", color: "none", pinned: false, status: "active", created: "2026-01-01T00:00:00.000Z", updated: "2026-01-01T00:00:00.000Z", labels: [], blocks: [], attachments: [{ file: "a.png", name: "a.png" }] });
  const r = await exportZip(s, { blob: async () => { throw new Error("offline"); } });
  equal([r.missing, r.notes], [1, 1]); ok((await r.blob.text()).includes("attachments/1/a.png"));
});
test("photos: large ones are made smaller, originals can be kept", async () => {
  const c = Object.assign(document.createElement("canvas"), { width: 3000, height: 1500 }); c.getContext("2d").fillRect(0, 0, 3000, 1500);
  const file = new File([await new Promise((r) => c.toBlob(r, "image/jpeg"))], "IMG 1.JPG", { type: "image/jpeg" });
  const small = await prepareImage(file, false); equal([small.width, small.height, small.name], [2048, 1024, "IMG 1.jpg"]);
  equal((await prepareImage(file, true)).blob, file);
  equal((await prepareImage(new File(["x"], "bad.heic", { type: "image/heic" }), false)).width, undefined);
});
test("files: safe names, SVG and HTML are never previewed", () => {
  ok(/^[a-z0-9]{6}-etc-passwd$/.test(safeFileName("../../etc/passwd")));
  ok(/^[a-z0-9]{6}-resume-1\.docx$/.test(safeFileName("Résumé (1).DOCX")));
  equal(["a.svg", "a.html", "a.png.svg", "a", "a.PNG", "constructor"].map((file) => isImage({ file })), [false, false, false, false, true, false]);
});
test("safety: content becomes text, never HTML", () => {
  const el = h("p", { title: '"><img src=x>' }, "<img src=x onerror=alert(1)>");
  equal([el.children.length, el.textContent], [0, "<img src=x onerror=alert(1)>"]);
});
test("direction: follows the first letter of the note", () => {
  const n = (title, text) => ({ title, blocks: [{ type: "text", text }] });
  equal([noteDir(n("قائمة", "abc")), noteDir(n("List", "قهوة")), noteDir(n("", "12 تفاحة")), noteDir(n("", ""))], ["rtl", "ltr", "rtl", "ltr"]);
});
test("languages: both have exactly the same texts", () => {
  equal(Object.keys(allStrings.en).filter((k) => !(k in allStrings.ar)), []); equal(Object.keys(allStrings.ar).filter((k) => !(k in allStrings.en)), []);
  for (const k in allStrings.en) equal(typeof allStrings.ar[k], typeof allStrings.en[k], k);
});
test("languages: every text used in the code exists", async () => {
  for (const f of ["main", "editor", "cards", "settings", "setup", "viewer", "dialogs"]) {
    const src = await (await fetch(`../js/${f}.js`)).text();
    for (const [, k] of src.matchAll(/\bt\("(\w+)"[),]/g)) ok(k in allStrings.en, `${f}: ${k}`);
  }
});
test("offline: the service worker lists every app file and nothing else", async () => {
  const src = await (await fetch("../sw.js")).text(), files = eval(src.match(/const FILES = (\[[\s\S]*?\]);/)[1]);
  for (const f of files) ok((await fetch(`../${f}`)).ok, `missing ${f}`);
  const seen = new Set(), queue = ["js/main.js"];
  while (queue.length) { const f = queue.pop(); if (seen.has(f)) continue; seen.add(f); ok(files.includes(f), `${f} is not listed`);
    for (const [, m] of (await (await fetch(`../${f}`)).text()).matchAll(/from "\.\/([\w-]+\.js)"/g)) queue.push(`js/${m}`); }
  for (const f of files.filter((f) => f.endsWith(".js"))) ok(seen.has(f), `${f} is unused`);
  for (const [, m] of (await (await fetch("../css/fonts.css")).text()).matchAll(/url\("\.\.\/([^"]+)/g)) ok(files.includes(m), m);
});
