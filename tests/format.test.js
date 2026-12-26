import { test, ok, equal } from "./harness.js";
import { parseNote, serializeNote, sameContent, gitBlobSha, FORMAT_README, newId, isSafeName } from "../js/format.js";

const full = {
  id: "20260115-213000-k3f9a", title: 'He said "hi": #1, [ok] \\ شقة', color: "moss", pinned: true, labels: ["Home", "شقة", 'a, "b"', "it's"], status: "archived",
  created: "2026-01-15T19:30:00.000Z", updated: "2026-01-15T19:42:10.000Z",
  attachments: [{ file: "x7k2p9-receipt.jpg", name: 'my "receipt", {1}.jpg', type: "image/jpeg", size: 204800, width: 1200, height: 1600, from: "other-note" }],
  blocks: [{ type: "text", text: "Hello\n\n  indented\n---\nid: not front matter\nمرحبا" }, { type: "list", items: [{ text: "Olive oil", done: false }, { text: "[link](x) - [ ] odd", done: true }] }, { type: "text", text: "After" }],
};

test("format: a full note survives writing and reading", () => equal(parseNote(serializeNote(full), full.id), full));
test("format: writing is stable", () => { const once = serializeNote(full); equal(serializeNote(parseNote(once, full.id)), once); });
test("format: an empty note", () => {
  const n = { ...full, title: "", labels: [], attachments: [], blocks: [] };
  equal(parseNote(serializeNote(n), n.id), n);
});
test("format: checklists use the documented marks", () => {
  const text = serializeNote(full);
  ok(text.includes("\n- [ ] Olive oil\n- [x] [link]"));
});
test("format: loose YAML written by hand", () => {
  const n = parseNote(`---
title: Fix bug #3: urgent
color: Moss
pinned: yes
labels:
  - Home
  - 'It''s mine'
status: trashed
created: 2026-01-02
attachments:
  - file: abc.pdf
    name: Lease: final.pdf
    size: "120"
  - plain.zip
  - {file: x.png, name: "a, b.png"}
---
* [X] done
+ [ ] open`, "my-id");
  equal([n.id, n.title, n.color, n.pinned, n.labels, n.status, n.created], ["my-id", "Fix bug #3: urgent", "moss", true, ["Home", "It's mine"], "trash", "2026-01-02T00:00:00.000Z"]);
  equal(n.attachments, [{ file: "abc.pdf", name: "Lease: final.pdf", size: 120 }, { file: "plain.zip", name: "plain.zip" }, { file: "x.png", name: "a, b.png" }]);
  equal(n.blocks, [{ type: "list", items: [{ text: "done", done: true }, { text: "open", done: false }] }]);
});
test("format: labels in other shapes", () => {
  equal(parseNote("---\nlabels: [Home, Work]\n---\n", "a").labels, ["Home", "Work"]);
  equal(parseNote("---\nlabels: Home, Work\n---\n", "a").labels, ["Home", "Work"]);
  equal(parseNote("---\nlabels: [\n  Home,\n  \"a, b\"\n]\n---\n", "a").labels, ["Home", "a, b"]);
});
test("format: no front matter, broken front matter, Windows line ends", () => {
  equal(parseNote("just text", "a").blocks, [{ type: "text", text: "just text" }]);
  equal(parseNote("---\ntitle: x\nno end", "a").blocks[0].text, "---\ntitle: x\nno end");
  equal(parseNote("\uFEFF---\r\ntitle: \"T\"\r\n---\r\n\r\nline\r\n- [x] a\r\n", "a").blocks, [{ type: "text", text: "line" }, { type: "list", items: [{ text: "a", done: true }] }]);
});
test("format: unknown fields are kept", () => {
  const src = "---\ntitle: \"T\"\nsource: web\nreview:\n  by: me\n  on: 2026\n---\n\nx\n";
  const out = serializeNote(parseNote(src, "a"));
  ok(out.includes("source: web\nreview:\n  by: me\n  on: 2026"), out);
  equal(parseNote(out, "a").extra, parseNote(src, "a").extra);
});
test("format: nested checklist indents are kept", () => ok(serializeNote(parseNote("- [ ] a\n  - [x] b", "a")).includes("- [ ] a\n  - [x] b")));
test("format: unsafe attachment names are refused", () => {
  for (const f of ["../../README.md", "a/b", "..", "a\\\\b", ""]) equal(parseNote(`---\nattachments:\n  - {"file": ${JSON.stringify(f)}}\n---\n`, "a").attachments, [], f);
  const n = parseNote(`---\nattachments:\n  - {"file": "ok.png", "from": "../x", "type": "text/html<script>"}\n---\n`, "a");
  equal(n.attachments, [{ file: "ok.png", name: "ok.png" }]);
  ok(!isSafeName("a\u0000"));
});
test("format: HTML stays plain text", () => equal(parseNote("<img src=x onerror=alert(1)>", "a").blocks[0].text, "<img src=x onerror=alert(1)>"));
test("format: strange input never throws", () => {
  for (const s of ["", "---", "---\n---", "---\n:\n---", "---\n- a\n---\nb", "---\nattachments: [\n---\n", "---\nattachments: {}\nlabels: {a: [}\n---", "---\ncreated: 99999999999\n---"]) serializeNote(parseNote(s, "a"));
});
test("format: comparing ignores only the edit time", () => {
  ok(sameContent(full, { ...full, updated: "2030-01-01T00:00:00.000Z" }));
  ok(!sameContent(full, { ...full, pinned: false }));
});
test("format: SHA matches git", async () => equal(await gitBlobSha("hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a"));
test("format: the example in the data README is a valid note", () => {
  const n = parseNote(FORMAT_README.match(/```markdown\n([\s\S]*?)```/)[1], "x");
  equal([n.title, n.labels.length, n.attachments.length, n.blocks.length], ["Groceries", 2, 1, 2]);
});
test("format: ids are unique and safe", () => { const ids = new Set(Array.from({ length: 200 }, () => newId())); ok(ids.size === 200 && [...ids].every((i) => /^\d{8}-\d{6}-[a-z0-9]{5}$/.test(i))); });
