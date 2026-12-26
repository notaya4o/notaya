// GitHub REST client. The token only ever travels in the Authorization header.

const API = "https://api.github.com";
const enc = encodeURIComponent;
const encPath = (path) => path.split("/").map(enc).join("/");

export class ApiError extends Error {
  // kind: offline, auth, forbidden, notfound, rate, conflict, empty, toolarge, server, public, other
  constructor(kind, { status = 0, retryAt = 0, detail = "" } = {}) {
    super(`${kind}${status ? ` (${status})` : ""}${detail ? `: ${detail}` : ""}`);
    Object.assign(this, { kind, status, retryAt, detail });
  }
}

export function classify(status, header, message = "", now = Date.now()) {
  const detail = String(message).slice(0, 200);
  const retryAfter = Number(header("retry-after"));
  const limited = status === 429 || retryAfter > 0 || header("x-ratelimit-remaining") === "0" || /rate limit|abuse/i.test(detail);
  if ((status === 403 || status === 429) && limited) {
    const reset = Number(header("x-ratelimit-reset")) * 1000;
    const retryAt = retryAfter > 0 ? now + retryAfter * 1000
      : header("x-ratelimit-remaining") === "0" && reset > now ? reset + 1000 : now + 60000;
    return new ApiError("rate", { status, retryAt, detail });
  }
  if (status === 401) return new ApiError("auth", { status, detail });
  if (status === 403) return new ApiError(/too large/i.test(detail) ? "toolarge" : "forbidden", { status, detail });
  if (status === 404) return new ApiError("notfound", { status, detail });
  if (status === 409) return new ApiError(/empty/i.test(detail) ? "empty" : "conflict", { status, detail });
  if (status === 413) return new ApiError("toolarge", { status, detail });
  if (status === 422) return new ApiError(/too large|too big|size/i.test(detail) ? "toolarge" : /sha/i.test(detail) ? "conflict" : "other", { status, detail });
  if (status >= 500) return new ApiError("server", { status, detail });
  return new ApiError("other", { status, detail });
}

export function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export class GitHub {
  constructor({ owner, repo, branch, token }, { fetch: f = (...a) => fetch(...a), xhr = globalThis.XMLHttpRequest } = {}) {
    Object.assign(this, { branch, f, xhr });
    this.base = `${API}/repos/${enc(owner)}/${enc(repo)}`;
    this.auth = token;
    this.emptyRepo = false;
  }

  headers(accept = "application/vnd.github+json") {
    return { Accept: accept, Authorization: `Bearer ${this.auth}`, "X-GitHub-Api-Version": "2022-11-28" };
  }

  async request(method, path, { body, accept, headers, as = "json", timeout = 45000 } = {}) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeout);
    try {
      let res;
      try {
        res = await this.f(this.base + path, {
          method, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: abort.signal,
          headers: { ...this.headers(accept), ...(body && { "Content-Type": "application/json" }), ...headers },
          body: body && JSON.stringify(body),
        });
      } catch { throw new ApiError("offline"); }
      if (res.status === 304) return { status: 304 };
      if (!res.ok) {
        const message = await res.json().then((j) => j.message, () => "");
        throw classify(res.status, (n) => res.headers.get(n), message);
      }
      try {
        const data = as === "json" ? await res.json() : as === "blob" ? await res.blob() : await res.text();
        return { status: res.status, data, etag: res.headers.get("etag") };
      } catch { throw new ApiError("offline"); }
    } finally { clearTimeout(timer); }
  }

  async getRepo() { return (await this.request("GET", "")).data; }
  async getBranch(name = this.branch) { return (await this.request("GET", `/branches/${enc(name)}`)).data; }

  // A stored blob is not part of any commit, so this proves write access
  // without changing the repository.
  async testWrite() { await this.request("POST", "/git/blobs", { body: { content: "Notes connection test", encoding: "utf-8" } }); }

  // Every file in the branch. `partial` means GitHub cut the list short, so
  // a missing file must not be read as a deleted one.
  async getTree(etag) {
    let res;
    try {
      res = await this.request("GET", `/git/trees/${enc(this.branch)}?recursive=1`, { headers: etag && { "If-None-Match": etag } });
    } catch (e) {
      if (e.kind !== "empty") throw e;
      this.emptyRepo = true;
      return { empty: true, entries: [] };
    }
    this.emptyRepo = false;
    if (res.status === 304) return { notModified: true };
    let { tree: entries, truncated } = res.data;
    if (truncated) {
      const root = (await this.request("GET", `/git/trees/${enc(this.branch)}`)).data.tree;
      const folder = root.find((e) => e.path === "notes" && e.type === "tree");
      const notes = folder ? (await this.request("GET", `/git/trees/${enc(folder.sha)}`)).data : { tree: [] };
      entries = [...root, ...notes.tree.map((e) => ({ ...e, path: `notes/${e.path}` }))];
      truncated = notes.truncated;
    }
    return { entries, etag: res.etag, partial: Boolean(truncated) };
  }

  async getBlobText(sha) {
    return (await this.request("GET", `/git/blobs/${enc(sha)}`, { accept: "application/vnd.github.raw+json", as: "text" })).data;
  }

  async getFile(path) {
    return (await this.request("GET", `/contents/${encPath(path)}?ref=${enc(this.branch)}`,
      { accept: "application/vnd.github.raw+json", as: "blob", timeout: 300000 })).data;
  }

  async listFolder(path) {
    try {
      const { data } = await this.request("GET", `/contents/${encPath(path)}?ref=${enc(this.branch)}`);
      return (Array.isArray(data) ? data : [data]).filter((e) => e.type === "file").map(({ path, sha }) => ({ path, sha }));
    } catch (e) { if (e.kind === "notfound") return []; throw e; }
  }

  // Creates a file (no sha) or updates it (with the last known sha).
  async putFile(path, content, { sha, message, onProgress } = {}) {
    const blob = typeof content === "string" ? new Blob([content]) : content;
    const body = { message, content: await toBase64(blob), ...(sha && { sha }),
      // The first commit of an empty repository creates its default branch.
      ...(!this.emptyRepo && { branch: this.branch }) };
    const url = `/contents/${encPath(path)}`;
    const data = onProgress && this.xhr ? await this.upload(url, body, onProgress)
      : (await this.request("PUT", url, { body, timeout: 300000 })).data;
    this.emptyRepo = false;
    return data.content.sha;
  }

  // fetch cannot report upload progress, XMLHttpRequest can.
  upload(path, body, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new this.xhr();
      xhr.open("PUT", this.base + path);
      for (const [k, v] of Object.entries(this.headers())) xhr.setRequestHeader(k, v);
      xhr.setRequestHeader("Content-Type", "application/json");
      xhr.timeout = 15 * 60000;
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      xhr.onerror = xhr.ontimeout = xhr.onabort = () => reject(new ApiError("offline"));
      xhr.onload = () => {
        let json = {};
        try { json = JSON.parse(xhr.responseText); } catch { /* error page */ }
        if (xhr.status >= 200 && xhr.status < 300 && json.content) resolve(json);
        else reject(classify(xhr.status, (n) => xhr.getResponseHeader(n), json.message));
      };
      xhr.send(new Blob([JSON.stringify(body)], { type: "application/json" }));
    });
  }

  async deleteFile(path, sha, message) {
    await this.request("DELETE", `/contents/${encPath(path)}`, { body: { message, sha, branch: this.branch } });
  }
}
