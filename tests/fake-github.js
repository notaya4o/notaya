// A small stand-in for the GitHub API with the behaviour sync relies on:
// SHA checks, empty repositories, ETags, one write at a time, and failures.
import { gitBlobSha } from "../js/format.js";

const decode = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export class FakeGitHub {
  files = new Map();      // path -> { sha, bytes }
  blobs = new Map();
  log = [];               // "METHOD path" of every request
  commits = 0;
  private = true;
  empty = true;
  branch = "main";
  token = "github_pat_test_0123456789";
  canWrite = true;
  online = true;
  failures = [];          // functions (method, path) => response | "drop" | "lose-answer" | undefined
  writing = 0; maxWriting = 0;
  delay = 0;

  // Changes made outside the app, for example by Claude.
  async edit(path, text) {
    const bytes = new TextEncoder().encode(text), sha = await gitBlobSha(text);
    this.files.set(path, { sha, bytes }); this.blobs.set(sha, bytes);
    this.empty = false; this.commits++;
    return sha;
  }
  remove(path) { this.files.delete(path); this.commits++; }
  text(path) { const f = this.files.get(path); return f && new TextDecoder().decode(f.bytes); }
  notePaths() { return [...this.files.keys()].filter((p) => p.startsWith("notes/")); }

  fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    const path = decodeURIComponent(url.replace(/^https:\/\/api\.github\.com\/repos\/[^/?]+\/[^/?]+/, ""));
    this.log.push(`${method} ${path}`);
    if (options.cache !== "no-store") throw new Error("API answers must not be cached");
    if (url.includes(this.token)) throw new Error("token in URL");
    if (this.delay) await new Promise((r) => setTimeout(r, this.delay));
    if (!this.online) throw new TypeError("Failed to fetch");
    let lose = false;
    for (const fail of [...this.failures]) {
      const result = fail(method, path);
      if (result === "drop") throw new TypeError("Failed to fetch");
      if (result === "lose-answer") lose = true;
      else if (result) return result;
    }
    if (options.headers.Authorization !== `Bearer ${this.token}`) return reply(401, { message: "Bad credentials" });
    const write = method !== "GET";
    if (write) { this.writing++; this.maxWriting = Math.max(this.maxWriting, this.writing); }
    try {
      const res = await this.handle(method, path, options);
      if (lose) throw new TypeError("Failed to fetch");
      return res;
    } finally { if (write) this.writing--; }
  };

  async handle(method, path, { body, headers }) {
    body = body && JSON.parse(body);
    if (path === "") return reply(200, { private: this.private, default_branch: "main", name: "notes-data", owner: { login: "Tester" } });
    if (method !== "GET" && !this.canWrite) return reply(403, { message: "Resource not accessible by personal access token" });
    if (path.startsWith("/git/") && this.empty) return reply(409, { message: "Git Repository is empty." });

    if (path.startsWith("/git/trees/")) {
      const ref = path.slice(11).replace("?recursive=1", "");
      if (ref !== this.branch) return reply(404, { message: "Not Found" });
      const etag = `W/"${this.commits}"`;
      if (headers["If-None-Match"] === etag) return new Response(null, { status: 304 });
      const files = this.staleTree ?? this.files;
      return reply(200, { tree: [...files].map(([p, f]) => ({ path: p, type: "blob", sha: f.sha })), truncated: Boolean(this.truncated) }, { etag });
    }
    if (method === "POST" && path === "/git/blobs") return reply(201, { sha: "x" });
    if (path.startsWith("/git/blobs/")) { const b = this.blobs.get(path.slice(11)); return b ? new Response(b) : reply(404, { message: "Not Found" }); }

    const file = path.match(/^\/contents\/(.*?)(?:\?ref=.*)?$/)?.[1];
    if (!file) return reply(404, { message: "Not Found" });
    const now = this.files.get(file);
    if (method === "GET") {
      if (now) return headers.Accept.includes("raw") ? new Response(now.bytes) : reply(200, { type: "file", path: file, sha: now.sha });
      const inside = [...this.files].filter(([p]) => p.startsWith(`${file}/`));
      return inside.length ? reply(200, inside.map(([p, f]) => ({ type: "file", path: p, sha: f.sha }))) : reply(404, { message: "Not Found" });
    }
    if (this.empty && body.branch) return reply(404, { message: `Branch ${body.branch} not found` });
    if (method === "PUT") {
      if (now && !body.sha) return reply(422, { message: 'Invalid request.\n\n"sha" wasn\'t supplied.' });
      if (body.sha && now?.sha !== body.sha) return reply(409, { message: `${file} does not match ${body.sha}` });
      const bytes = decode(body.content);
      const sha = await gitBlobSha(new TextDecoder().decode(bytes));
      this.files.set(file, { sha, bytes }); this.blobs.set(sha, bytes);
      this.empty = false; this.commits++;
      return reply(now ? 200 : 201, { content: { sha } });
    }
    if (method === "DELETE") {
      if (!now) return reply(404, { message: "Not Found" });
      if (now.sha !== body.sha) return reply(409, { message: "does not match" });
      this.files.delete(file); this.commits++;
      return reply(200, {});
    }
  }
}

export const reply = (status, json, headers = {}) => new Response(JSON.stringify(json), { status, headers });

// XMLHttpRequest that answers from the fake, with progress events.
export function fakeXhr(fake) {
  return class {
    upload = {}; headers = {};
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(k, v) { this.headers[k] = v; }
    getResponseHeader(k) { return this.res.headers.get(k); }
    async send(blob) {
      try {
        for (let i = 1; i <= 5; i++) {
          this.upload.onprogress?.({ lengthComputable: true, loaded: i, total: 5 });
          if (fake.uploadStep) await new Promise((r) => setTimeout(r, fake.uploadStep));
        }
        this.res = await fake.fetch(this.url, { method: this.method, headers: this.headers, body: await blob.text(), cache: "no-store" });
        this.status = this.res.status; this.responseText = await this.res.text();
        this.onload();
      } catch { this.onerror(); }
    }
  };
}
