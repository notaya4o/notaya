import { serializeNote, notePath, attachmentPath, FORMAT_README } from "./format.js";
import { Zip } from "./zip.js";

// Everything in one ZIP, in the same layout as the repository. Files that
// cannot be loaded are listed inside instead of failing the whole export.
export async function exportZip(store, loader, onProgress = () => {}) {
  const zip = new Zip();
  const missing = [];
  const notes = store.notes();
  const files = new Map(notes.flatMap((n) => n.attachments.map((a) => [attachmentPath(n.id, a), [n.id, a]])));
  await zip.add("README.md", FORMAT_README);
  for (const n of notes) await zip.add(notePath(n.id), serializeNote(n), new Date(n.updated));
  let done = 0;
  for (const [path, [noteId, a]] of files) {
    onProgress(done++, files.size);
    try { await zip.add(path, await loader.blob(noteId, a)); }
    catch (e) { if (e.message === "zip-too-large") throw e; missing.push(path); }
  }
  if (missing.length) await zip.add("MISSING-FILES.txt", `These files could not be downloaded:\n\n${missing.join("\n")}\n`);
  return { blob: zip.finish(), missing: missing.length, notes: notes.length };
}
