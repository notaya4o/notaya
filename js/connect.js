// Checks what the person typed, then the connection, before anything is saved.
import { GitHub, ApiError } from "./github.js";
import { FORMAT_README } from "./format.js";

// Accepts plain names or a pasted github.com address.
export function readFields({ owner, repo, branch, token }) {
  const clean = { owner: owner.trim().replace(/^@/, ""), repo: repo.trim(), branch: branch.trim() || "main", token: token.trim() };
  const link = [clean.owner, clean.repo].map((v) => v.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)(?:\/([^/\s?#]+))?/i)).find(Boolean);
  if (link) { clean.owner = link[1]; if (link[2]) clean.repo = link[2]; }
  const pair = clean.repo.match(/^([\w-]+)\/([\w.-]+)$/);
  if (pair) [, clean.owner, clean.repo] = pair;
  clean.repo = clean.repo.replace(/\.git$/, "");
  const errors = {};
  if (!/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(clean.owner)) errors.owner = "badOwner";
  if (!/^[\w.-]{1,100}$/.test(clean.repo) || /^\.+$/.test(clean.repo)) errors.repo = "badRepo";
  if (!/^[^\s~^:?*[\\]+$/.test(clean.branch) || clean.branch.includes("..")) errors.branch = "badBranch";
  if (!clean.token) errors.token = "noToken";
  else if (/^gh[a-z]_/.test(clean.token)) errors.token = "classicToken";
  else if (!/^[\x21-\x7e]{20,}$/.test(clean.token)) errors.token = "badToken";
  return { fields: clean, errors };
}

// Resolves with the account to save, or throws { code, field }.
export async function testConnection(fields, options) {
  const api = new GitHub(fields, options);
  const fail = (code, field, detail = {}) => Object.assign(new Error(code), { code, field, ...detail });
  const explain = (e, codes) => {
    if (!(e instanceof ApiError)) return e;
    if (e.kind === "offline") return fail("connOffline");
    if (e.kind === "auth") return fail("connAuth", "token");
    if (e.kind === "rate") return fail("connRate");
    return codes[e.kind] ?? fail("connOther", null, { detail: String(e.status || "") });
  };

  let repo;
  try { repo = await api.getRepo(); }
  catch (e) { throw explain(e, { notfound: fail("connNotFound", "repo"), forbidden: fail("connForbidden", "token") }); }
  if (repo.private !== true) throw fail("connPublic", "repo");

  const noWrite = fail("connNoWrite", "token");
  const tree = await api.getTree().catch((e) => {
    if (e.kind === "notfound") return null;
    throw explain(e, { forbidden: noWrite });
  });
  if (!tree) throw fail("connNoBranch", "branch", { branch: repo.default_branch });
  try {
    if (tree.empty) {
      // First commit. It also creates the branch, which is always the default one.
      fields = { ...fields, branch: repo.default_branch || fields.branch };
      await api.putFile("README.md", FORMAT_README, { message: "Set up notes" });
    } else await api.testWrite();
  } catch (e) { throw explain(e, { forbidden: noWrite, notfound: noWrite }); }
  // Use GitHub's own spelling so the same account always maps to the same local data.
  return { ...fields, owner: repo.owner?.login ?? fields.owner, repo: repo.name ?? fields.repo };
}
