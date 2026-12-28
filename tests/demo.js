// Runs the real app against the simulated GitHub, with sample notes.
// demo.html?lang=ar&state=setup|empty|loading|offline|auth|rate|public|file|slow
// Uses its own storage, so it can never touch a real account.
import { FakeGitHub, fakeXhr, reply } from "./fake-github.js";
import { serializeNote } from "../js/format.js";

const q = new URLSearchParams(location.search), state = q.get("state");
const store = document.documentElement.dataset.storage += q.get("id") ? `-${q.get("id")}` : "";
const fake = window.fake = new FakeGitHub();
const realFetch = window.fetch.bind(window);
window.fetch = (url, o) => String(url).startsWith("https://api.github.com/") ? fake.fetch(String(url), o) : realFetch(url, o);
window.XMLHttpRequest = fakeXhr(fake);

if (!q.has("keep")) {
  for (const k of Object.keys(localStorage)) if (k.startsWith(`${store}:`)) localStorage.removeItem(k);
  await new Promise((r) => { const d = indexedDB.deleteDatabase(`${store}:tester/notes-data@main`); d.onsuccess = d.onerror = r; });
}
if (q.get("lang")) localStorage.setItem(`${store}:lang`, q.get("lang"));
if (state !== "setup") localStorage.setItem(`${store}:account`, JSON.stringify({ owner: "tester", repo: "notes-data", branch: "main", token: fake.token }));

const at = (days, h, m) => { const d = new Date(); d.setDate(d.getDate() - days); d.setHours(h, m, 0, 0); return d.toISOString(); };
let n = 0;
const note = (o) => fake.edit(`notes/sample-${++n}.md`, serializeNote({ id: `sample-${n}`, title: "", color: "none", pinned: false, labels: [], status: "active", attachments: [], created: at(30, 9, 0), ...o }));
const text = (s) => ({ type: "text", text: s });
const list = (...items) => ({ type: "list", items: items.map((i) => i.startsWith("*") ? { text: i.slice(1), done: true } : { text: i, done: false }) });

if (state !== "empty" && state !== "setup") {
  const photo = new Uint8Array(await (await realFetch("tests/shelf-sketch.png")).arrayBuffer());
  fake.files.set("attachments/sample-3/a1b2c3-shelf-sketch.png", { sha: "photo", bytes: photo });
  await note({ title: "Groceries", color: "moss", pinned: true, labels: ["Home"], updated: at(0, 0, 20), blocks: [list("Olive oil", "خبز وزعتر", "Lemons, 6 or so", "لبن", "Washing powder", "*Eggs", "*قهوة")] });
  await note({ title: "أسئلة لصاحب الشقة", pinned: true, labels: ["Home", "شقة"], updated: at(1, 21, 40), blocks: [text("هل الماء والكهرباء ضمن الإيجار؟\nمن المسؤول عن صيانة السخان؟\nموعد المعاينة الخميس الساعة 5.\n\nAsk about the parking spot too.")] });
  await note({ title: "Hallway shelf", labels: ["Home"], updated: at(1, 19, 5), attachments: [{ file: "a1b2c3-shelf-sketch.png", name: "shelf-sketch.png", type: "image/png", size: photo.length, width: 900, height: 680 }], blocks: [text("Three boards, 18 mm. Leave 32 cm between the lower two so the tall books fit.")] });
  await note({ updated: at(1, 23, 12), color: "ink", blocks: [text("The library closes at 9 on Thursdays, not 8.")] });
  await note({ title: "Two days in Aqaba", color: "rust", labels: ["Travel"], updated: at(2, 18, 30), blocks: [text("Bus leaves at 7:00 from the north station."), list("Swimsuits", "واقي شمس", "Phone charger", "Snorkel from Sami", "*Book the room", "*Bus tickets")] });
  await note({ title: "شوربة العدس", color: "wine", labels: ["Recipes"], updated: at(3, 20, 15), blocks: [text("كوب ونصف عدس أحمر\nبصلة وجزرتان\nملعقة كمون صغيرة\n\nتُسلق المكونات 25 دقيقة ثم تُخلط. يضاف الليمون عند التقديم.")] });
  await note({ title: "Car insurance", color: "slate", updated: at(4, 11, 0), attachments: [{ file: "p1-policy.pdf", name: "policy-2027.pdf", type: "application/pdf", size: 1290000 }, { file: "p2-file.pdf", name: "وصل الدفع.pdf", type: "application/pdf", size: 184000 }], blocks: [text("Renews 14 March. Ask for the no-claims discount before paying.")] });
  await fake.edit("attachments/sample-7/p1-policy.pdf", "sample"); await fake.edit("attachments/sample-7/p2-file.pdf", "sample");
  await note({ title: "Books to find", color: "plum", labels: ["Reading"], updated: at(6, 22, 48), blocks: [list("Season of Migration to the North", "رجال في الشمس", "The Waves", "Invisible Cities", "*The Periodic Table")] });
  await note({ updated: at(8, 0, 34), blocks: [text("اتصل بالجدة يوم الجمعة قبل الغداء.")] });
  await note({ title: "Guitar, slow practice", updated: at(9, 21, 10), labels: ["Music"], blocks: [text("Ten minutes of scales with the metronome at 60. Move up by 4 only when it is clean three times in a row.\n\nThen the bridge, left hand alone. The stretch on the second bar is easier with the thumb lower.\n\nStop before the hand gets tired.")] });
  await note({ title: "Old router settings", status: "archived", updated: at(60, 12, 0), blocks: [text("Channel 11 worked best.")] });
  await note({ title: "Draft of the speech", status: "trash", updated: at(5, 12, 0), blocks: [text("Too long. Start again.")] });
}
const fail = (r) => fake.failures.push(r);
if (state === "loading") fake.delay = 1e8;
if (state === "slow") { fake.delay = 150; fake.uploadStep = 600; }
if (state === "offline") fake.online = false;
if (state === "auth") fake.token = "expired";
if (state === "public") fake.private = false;
if (state === "rate") fail(() => reply(403, { message: "rate limit" }, { "retry-after": "900" }));
if (state === "file") fail((m, p) => m === "PUT" && p.includes("attachments") ? reply(422, { message: "file is too large" }) : undefined);
// This page has a base address, so "#note/..." links would leave it.
addEventListener("click", (e) => {
  const hash = e.target.closest?.("a")?.getAttribute("href");
  if (hash?.startsWith("#") && !e.defaultPrevented) { e.preventDefault(); location.hash = hash; }
});
await import("../js/main.js");
