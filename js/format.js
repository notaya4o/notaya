// The note file format: front matter followed by plain text and checklists.
// Files are also edited by hand and by Claude, so reading is forgiving and
// writing is strict. Front matter keys the app does not know are kept as is.

export const COLORS = ["none", "wine", "moss", "ink", "plum", "rust", "slate"];
export const STATUSES = ["active", "archived", "trash"];
export const CONFLICT_LABEL = "Conflict copy";
const KNOWN = new Set(["id", "title", "color", "pinned", "labels", "status", "created", "updated", "attachments"]);

export function isSafeName(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 200 &&
    name !== "." && name !== ".." && !/[/\\\u0000-\u001f\u007f]/.test(name);
}

export const notePath = (id) => `notes/${id}.md`;
export const attachmentPath = (noteId, a) => `attachments/${a.from || noteId}/${a.file}`;

export function newId(now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `${stamp}-${randomCode(5)}`;
}
export function randomCode(length) {
  return [...crypto.getRandomValues(new Uint8Array(length))].map((b) => (b % 36).toString(36)).join("");
}

/* Reading */

function scalar(raw) {
  const v = String(raw ?? "").trim();
  if (v.length > 1 && v[0] === '"' && v.at(-1) === '"') {
    try { return String(JSON.parse(v)); } catch { return v.slice(1, -1); }
  }
  if (v.length > 1 && v[0] === "'" && v.at(-1) === "'") return v.slice(1, -1).replaceAll("''", "'");
  return v;
}

// Splits on commas that are not inside quotes.
function splitCommas(text) {
  const parts = [];
  let current = "", quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      current += c;
      if (c === "\\" && quote === '"') current += text[++i] ?? "";
      else if (c === quote) quote = "";
    } else if (c === "," ) { parts.push(current); current = ""; }
    else { if ((c === '"' || c === "'") && /(^|:)\s*$/.test(current)) quote = c; current += c; }
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function readList(value, children) {
  let v = value.trim();
  if (v.startsWith("[")) {
    v = [v, ...children.map((c) => c.trim())].join(" ");
    return splitCommas(v.replace(/^\[/, "").replace(/\]\s*$/, "")).map(scalar);
  }
  if (v) return splitCommas(v).map(scalar);
  return children.map((c) => c.match(/^\s*-\s+(.*)$/)?.[1]).filter(Boolean).map(scalar);
}

function readMap(text) {
  try { const parsed = JSON.parse(text); if (parsed && typeof parsed === "object") return parsed; } catch { /* not JSON */ }
  const out = {};
  for (const part of splitCommas(text.replace(/^\{/, "").replace(/\}\s*$/, ""))) {
    const m = part.match(/^["']?([\w-]+)["']?\s*:\s*(.*)$/);
    if (m) out[m[1]] = scalar(m[2]);
  }
  return out;
}

function readAttachments(value, children) {
  if (value.trim().startsWith("[")) {
    try { const list = JSON.parse([value, ...children].join("\n")); return Array.isArray(list) ? list : []; } catch { return []; }
  }
  const out = [];
  for (const line of children) {
    const start = line.match(/^\s*-\s+(.*)$/);
    const text = (start ? start[1] : line).trim();
    if (start && text.startsWith("{")) { out.push(readMap(text)); continue; }
    const pair = text.match(/^([\w-]+)\s*:\s*(.*)$/);
    if (start) out.push(pair ? { [pair[1]]: scalar(pair[2]) } : { file: scalar(text) });
    else if (pair && out.length) out.at(-1)[pair[1]] = scalar(pair[2]);
  }
  return out;
}

function cleanAttachment(a) {
  if (typeof a === "string") a = { file: a };
  if (!a || !isSafeName(a.file)) return null;
  const out = { file: a.file, name: typeof a.name === "string" && a.name.trim() ? a.name : a.file };
  if (typeof a.type === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(a.type)) out.type = a.type;
  for (const key of ["size", "width", "height"]) {
    const n = Math.round(Number(a[key]));
    if (Number.isFinite(n) && n >= 0 && a[key] !== "" && a[key] !== null) out[key] = n;
  }
  if (a.from !== undefined && isSafeName(a.from)) out.from = a.from;
  return out;
}

function readDate(value, fallback) {
  const ms = Date.parse(scalar(value));
  return Number.isNaN(ms) ? fallback : new Date(ms).toISOString();
}

export function parseNote(source, id) {
  const lines = String(source).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  const fields = new Map();
  let bodyStart = 0;
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (end > 0) {
      bodyStart = end + 1;
      let current = null;
      for (const line of lines.slice(1, end)) {
        const m = line.match(/^([A-Za-z_][\w-]*)\s*:(?:\s+(.*)|\s*)$/);
        if (m) { current = { value: m[2] ?? "", children: [], raw: [line] }; fields.set(m[1], current); }
        else if (current) { if (line.trim()) current.children.push(line); current.raw.push(line); }
        else fields.set(`\u0000${fields.size}`, { value: "", children: [], raw: [line] });
      }
    }
  }
  const get = (key) => scalar(fields.get(key)?.value);
  const list = (key, read) => fields.has(key) ? read(fields.get(key).value, fields.get(key).children) : [];
  const now = new Date().toISOString();
  const created = readDate(fields.get("created")?.value, readDate(fields.get("updated")?.value, now));
  const color = get("color").toLowerCase(), status = get("status").toLowerCase();
  const note = {
    id,
    title: get("title").replace(/\s*\n\s*/g, " "),
    color: COLORS.includes(color) ? color : "none",
    pinned: /^(true|yes|on|1)$/i.test(get("pinned")),
    labels: [...new Set(list("labels", readList).map((l) => l.trim()).filter(Boolean))],
    status: STATUSES.includes(status) ? status : status === "trashed" ? "trash" : status === "archive" ? "archived" : "active",
    created,
    updated: readDate(fields.get("updated")?.value, created),
    attachments: list("attachments", readAttachments).map(cleanAttachment).filter(Boolean),
    blocks: parseBody(lines.slice(bodyStart)),
  };
  const extra = [...fields].filter(([key]) => !KNOWN.has(key)).flatMap(([, f]) => f.raw).filter((l) => l.trim());
  if (extra.length) note.extra = extra;
  return note;
}

const ITEM = /^(\s*)[-*+] \[([ xX])\](?: (.*))?$/;

export function parseBody(lines) {
  const blocks = [];
  for (const line of lines) {
    const m = line.match(ITEM);
    const last = blocks.at(-1);
    if (m) {
      const item = { text: (m[3] ?? "").trim(), done: m[2] !== " " };
      if (m[1]) item.indent = m[1];
      if (last?.type === "list") last.items.push(item);
      else blocks.push({ type: "list", items: [item] });
    } else if (last?.type === "text") last.lines.push(line);
    else blocks.push({ type: "text", lines: [line] });
  }
  return blocks.map((b) => b.type === "list" ? b : { type: "text", text: trimBlankLines(b.lines.join("\n")) })
    .filter((b) => b.type === "list" || b.text);
}
const trimBlankLines = (s) => s.replace(/^(?:[ \t]*\n)+/, "").replace(/(?:\n[ \t]*)+$/, "").replace(/^[ \t]+$/, "");

/* Writing */

const plainId = (s) => /^[A-Za-z0-9][\w.-]*$/.test(s) ? s : JSON.stringify(s);

export function serializeNote(note) {
  const lines = [
    "---",
    `id: ${plainId(note.id)}`,
    `title: ${JSON.stringify(note.title.trim())}`,
    `color: ${note.color}`,
    `pinned: ${note.pinned}`,
    `labels: [${note.labels.map((l) => JSON.stringify(l)).join(", ")}]`,
    `status: ${note.status}`,
    `created: ${note.created}`,
    `updated: ${note.updated}`,
  ];
  if (note.attachments.length) {
    lines.push("attachments:");
    for (const a of note.attachments) {
      const pairs = Object.entries(cleanAttachment(a)).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);
      lines.push(`  - {${pairs.join(", ")}}`);
    }
  } else lines.push("attachments: []");
  if (note.extra) lines.push(...note.extra);
  lines.push("---", "");
  const body = serializeBody(note.blocks);
  return lines.join("\n") + (body ? `\n${body}\n` : "");
}

export function serializeBody(blocks) {
  return blocks.map((b) => b.type === "list"
    ? b.items.filter((i) => i.text.trim()).map((i) => `${i.indent || ""}- [${i.done ? "x" : " "}] ${i.text.trim()}`).join("\n")
    : trimBlankLines(b.text)).filter(Boolean).join("\n\n");
}

// Same note apart from the time it was edited?
export const sameContent = (a, b) =>
  serializeNote({ ...a, updated: "" }) === serializeNote({ ...b, updated: "" });

export const isEmptyNote = (n) => !n.title.trim() && !n.attachments.length && !serializeBody(n.blocks);

// The SHA Git gives a file with this content.
export async function gitBlobSha(text) {
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head); all.set(body, head.length);
  return [...new Uint8Array(await crypto.subtle.digest("SHA-1", all))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const FORMAT_MARK = "<!-- notes-app-format: 1 -->";
export const FORMAT_README = `${FORMAT_MARK}
# Notes data

Private notes, written by the Notaya app. The app and any editor (including Claude) can change these files.

## Files

- \`notes/<id>.md\`: one file per note. The file name without \`.md\` is the note's id.
- \`attachments/<note-id>/<file>\`: photos and files that belong to a note.

## A note

\`\`\`markdown
---
id: 20260115-213000-k3f9a
title: "Groceries"
color: moss
pinned: false
labels: ["Home", "شقة"]
status: active
created: 2026-01-15T19:30:00.000Z
updated: 2026-01-15T19:42:10.000Z
attachments:
  - {"file": "x7k2p9-receipt.jpg", "name": "receipt.jpg", "type": "image/jpeg", "size": 204800, "width": 1200, "height": 1600}
---

Any plain text. Markdown styling is shown as typed.

- [ ] Olive oil
- [x] Eggs
\`\`\`

| Field | Values |
| --- | --- |
| \`id\` | Same as the file name. Letters, digits, \`-\`, \`_\` and \`.\` |
| \`title\` | Text in double quotes. May be empty (\`""\`) |
| \`color\` | \`none\`, \`wine\`, \`moss\`, \`ink\`, \`plum\`, \`rust\` or \`slate\` |
| \`pinned\` | \`true\` or \`false\` |
| \`labels\` | List of texts in double quotes, \`[]\` when empty |
| \`status\` | \`active\`, \`archived\` or \`trash\` |
| \`created\`, \`updated\` | ISO 8601 time in UTC. Notes are sorted by \`updated\` |
| \`attachments\` | One line per file, \`[]\` when empty. \`file\` is the name in the attachments folder, \`name\` is what people see |

## When editing by hand or with Claude

- To add a note, create \`notes/<new-id>.md\`. Use a new id, for example the date, time and a few random letters.
- Set \`updated\` to the current time when you change a note.
- Checklist items are single lines that start with \`- [ ]\` or \`- [x]\`.
- To delete a note safely, set \`status: trash\`. Deleting the file removes the note from every device.
- To add a file, put it in \`attachments/<note-id>/\` and add a line under \`attachments\`. Keep files under 25 MB.
- Extra fields are kept, but the app does not show them.
- The label "Conflict copy" marks a second version, kept because a note changed in two places at once. Compare the two, then delete one.
- In a conflict copy, an attachment may have \`"from": "<note-id>"\`. The file is then in that note's folder.
`;
