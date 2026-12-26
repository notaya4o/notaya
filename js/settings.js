import { h, lockScroll } from "./dom.js";
import { icon } from "./icons.js";
import { t, formatDate } from "./i18n.js";
import { ask } from "./dialogs.js";
import { toast } from "./toast.js";
import { prefs } from "./session.js";
import { external, field, showErrors, tokenUrl } from "./setup.js";
import { readFields, testConnection } from "./connect.js";
import { exportZip } from "./export.js";
import { saveBlob } from "./files.js";

const dialog = document.getElementById("settings");
lockScroll(dialog, ".settings-body");
let installPrompt = null;
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; });
let off = null;

export const isSettingsOpen = () => dialog.open;
export function closeSettings() { off?.(); off = null; dialog.close(); }

// ctx: { account, store, sync, loader, onToken(account), onDisconnect(), leave() }
export function openSettings(ctx, { focusToken = false } = {}) {
  const { account, store, sync } = ctx;
  dialog.oncancel = (e) => { e.preventDefault(); ctx.leave(); };
  dialog.onpointerdown = (e) => { if (e.target === dialog) ctx.leave(); };
  dialog.setAttribute("aria-label", t("settings"));

  const synced = h("dd", {}), pending = h("p", { class: "small" });
  const live = () => {
    synced.textContent = ctx.lastSync() ? formatDate(new Date(ctx.lastSync()).toISOString()) : t("never");
    pending.textContent = t("unsynced", store.pending());
  };
  live();
  off = sync.onChange(live);

  const tokenForm = h("form", { class: "form", novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    const { fields, errors } = readFields({ ...account, token: tokenForm.elements.token.value });
    if (errors.token) return showErrors(tokenForm, errors).focus();
    const button = tokenForm.querySelector("[type=submit]");
    button.disabled = true; button.textContent = t("testing");
    try {
      const { token } = await testConnection(fields);
      ctx.onToken({ ...account, token });
      tokenForm.reset(); showErrors(tokenForm, {});
      toast(t("tokenSaved"));
    } catch (error) { toast(error.code ? t(error.code, error.branch) : t("connOther")); }
    button.disabled = false; button.textContent = t("saveToken");
  } },
    h("p", { class: "small" }, t("newTokenHint")), external(tokenUrl(account.owner), t("createToken"), "button"),
    field("token", "", { hint: true, secret: true, label: t("newToken") }),
    h("div", { class: "button-row" }, h("button", { class: "button", type: "submit" }, t("saveToken"))));
  const tokenBox = h("details", { class: "token-box", open: focusToken }, h("summary", {}, t("replaceToken")), tokenForm);

  const exportButton = h("button", { class: "button", type: "button", onclick: async () => {
    exportButton.disabled = true;
    try {
      const result = await exportZip(store, ctx.loader, (a, b) => { exportButton.textContent = t("exporting", a + 1, b); });
      saveBlob(result.blob, `notes-${new Date().toISOString().slice(0, 10)}.zip`);
      toast(result.missing ? t("exportMissing", result.missing) : t("exported", result.notes));
    } catch { toast(t("exportFailed")); }
    exportButton.disabled = false; exportButton.textContent = t("exportAction");
  } }, t("exportAction"));

  const disconnect = async () => {
    await store.flush();
    const count = store.pending();
    if (await ask({ title: t("disconnectTitle"), text: count ? t("disconnectDirty", count) : t("disconnectClean"), action: t("disconnect") })) ctx.onDisconnect();
  };

  const section = (title, ...content) => h("section", {}, h("h2", {}, title), ...content.filter(Boolean));
  dialog.replaceChildren(h("div", { class: "sheet" },
    h("div", { class: "editor-top" },
      h("button", { class: "icon-button", type: "button", "aria-label": t("back"), onclick: ctx.leave }, icon("back", 22)),
      h("h1", { class: "settings-title" }, t("settings"))),
    h("div", { class: "settings-body" },
      section(t("account"),
        h("dl", {}, h("dt", {}, t("connectedTo")), h("dd", {}, h("bdi", {}, `${account.owner}/${account.repo}`)),
          h("dt", {}, t("branch")), h("dd", {}, h("bdi", {}, account.branch)), h("dt", {}, t("lastSynced")), synced),
        pending,
        h("div", { class: "button-row" }, h("button", { class: "button", type: "button", onclick: () => sync.sync({ force: true }) }, t("syncNow"))),
        tokenBox),
      section(t("photos"), h("label", { class: "label-option" },
        h("input", { type: "checkbox", checked: prefs.get("keep-original") === "1", onchange: (e) => prefs.set("keep-original", e.target.checked ? "1" : "0") }), h("span", {}, t("keepOriginal"))),
        h("p", { class: "small" }, t("keepOriginalHint"))),
      section(t("exportTitle"), h("p", { class: "small" }, t("exportHint")), h("div", { class: "button-row" }, exportButton)),
      installPrompt && section(t("install"), h("p", { class: "small" }, t("installHint")),
        h("div", { class: "button-row" }, h("button", { class: "button", type: "button", onclick: () => { installPrompt?.prompt(); installPrompt = null; } }, t("installAction")))),
      section(t("disconnect"), h("p", { class: "small" }, t("disconnectHint")),
        h("div", { class: "button-row" }, h("button", { class: "button", type: "button", onclick: disconnect }, t("disconnect")))))));
  if (!dialog.open) dialog.showModal();
  if (focusToken) tokenForm.elements.token.focus();
}
