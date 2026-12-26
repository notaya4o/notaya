// Writes a ZIP file without compression. Photos and PDFs barely shrink anyway.
const TABLE = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export class Zip {
  parts = []; index = []; offset = 0; count = 0;

  async add(path, content, date = new Date()) {
    const blob = typeof content === "string" ? new Blob([content]) : content;
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    const name = new TextEncoder().encode(path);
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    const day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    const shared = [[2, 20], [2, 0x0800], [2, 0], [2, time], [2, day], [4, crc], [4, blob.size], [4, blob.size], [2, name.length], [2, 0]];
    this.index.push(pack([[4, 0x02014b50], [2, 20], ...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, this.offset]]), name);
    this.parts.push(pack([[4, 0x04034b50], ...shared]), name, blob);
    this.offset += 30 + name.length + blob.size;
    this.count++;
    if (this.offset > 0xffffffff || this.count > 65535) throw new Error("zip-too-large");
  }

  finish() {
    const size = this.index.reduce((n, p) => n + p.length, 0);
    return new Blob([...this.parts, ...this.index, pack([[4, 0x06054b50], [2, 0], [2, 0], [2, this.count], [2, this.count], [4, size], [4, this.offset], [2, 0]])], { type: "application/zip" });
  }
}

function pack(fields) {
  const view = new DataView(new ArrayBuffer(fields.reduce((n, [size]) => n + size, 0)));
  let at = 0;
  for (const [size, value] of fields) { size === 2 ? view.setUint16(at, value, true) : view.setUint32(at, value, true); at += size; }
  return new Uint8Array(view.buffer);
}
