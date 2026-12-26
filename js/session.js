// The connected account. Kept only in this browser, never in the notes repository.
import { Db } from "./db.js";

// Test pages set data-storage so they can never touch a real account.
const PREFIX = document.documentElement.dataset.storage || "notes-app";
const KEY = `${PREFIX}:account`;

export const prefs = {
  get: (key) => localStorage.getItem(`${PREFIX}:${key}`),
  set: (key, value) => localStorage.setItem(`${PREFIX}:${key}`, value),
  remove: (key) => localStorage.removeItem(`${PREFIX}:${key}`),
};

export function getAccount() {
  try {
    const a = JSON.parse(localStorage.getItem(KEY));
    return a?.owner && a?.repo && a?.branch && a?.token ? a : null;
  } catch { return null; }
}
export const saveAccount = ({ owner, repo, branch, token }) => localStorage.setItem(KEY, JSON.stringify({ owner, repo, branch, token }));

export const accountId = ({ owner, repo, branch }) => `${owner}/${repo}`.toLowerCase() + `@${branch}`;
export const dbName = (account) => `${PREFIX}:${accountId(account)}`;
export const channelName = (account) => `${PREFIX}:${accountId(account)}`;

export async function wipeAccount(account) {
  localStorage.removeItem(KEY);
  await Db.remove(dbName(account));
}
