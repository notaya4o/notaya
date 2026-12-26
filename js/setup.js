// First-run guide: create a repository, create a token, connect.
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { t, getLang, setLang } from "./i18n.js";
import { prefs } from "./session.js";
import { readFields, testConnection } from "./connect.js";

const REPO_URL = "https://github.com/new?name=notes-data&visibility=private&description=My+notes";
export const tokenUrl = (owner) => "https://github.com/settings/personal-access-tokens/new?name=Notes+app&description=Read+and+write+my+notes&expires_in=90&contents=write"
  + (owner ? `&target_name=${encodeURIComponent(owner)}` : "");
const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isInstalled = matchMedia("(display-mode: standalone)").matches || navigator.standalone;

export const external = (href, label, cls = "button accent-link") =>
  h("a", { class: cls, href, target: "_blank", rel: "noopener noreferrer" }, h("span", {}, label), icon("external", 18));

export function showSetup(root, onConnected) {
  // The step survives a trip to GitHub and back. The token is never part of it.
  let step = Math.min(3, Number(prefs.get("setup-step")) || 0);
  let typed = { owner: "", repo: "notes-data", branch: "main", token: "" };
  let hadMove = false;
  try { typed = { ...typed, ...JSON.parse(prefs.get("setup-fields") || "{}") }; } catch { /* start fresh */ }

  const go = (next) => { step = next; prefs.set("setup-step", step); hadMove = true; draw(); scrollTo(0, 0); };
  const nav = (...buttons) => h("div", { class: "button-row spread" }, h("button", { class: "button", type: "button", onclick: () => go(step - 1) }, t("back")), ...buttons);
  const guide = (title, lead, steps, link) => [h("h1", { tabindex: "-1" }, title), h("p", { class: "lead" }, lead),
    h("ol", { class: "steps" }, steps.map((s) => h("li", {}, s))), link,
    nav(h("button", { class: "button strong", type: "button", onclick: () => go(step + 1) }, t("next")))];

  function draw() {
    const pages = [welcome, repoPage, tokenPage, connectPage];
    const lang = (code, text) => h("button", { class: "segment", type: "button", lang: code, "aria-pressed": String(getLang() === code),
      onclick: () => { setLang(code); prefs.set("lang", code); draw(); } }, text);
    root.replaceChildren(h("main", { class: "setup" },
      h("div", { class: "setup-top" },
        h("p", { class: "setup-step" }, step ? t("stepOf", step, 3) : ""),
        h("div", { class: "segments", role: "group", "aria-label": t("language") }, lang("en", "English"), lang("ar", "العربية"))),
      ...pages[step]()));
    if (hadMove) root.querySelector("h1").focus();
  }

  const welcome = () => [
    h("h1", { class: "setup-title", tabindex: "-1" }, t("setupTitle")),
    h("p", { class: "lead" }, t("setupLead")),
    h("p", {}, t("setupTime")),
    isIos && !isInstalled && h("p", { class: "notice" }, t("iosFirst")),
    h("div", { class: "setup-actions" },
      h("button", { class: "button strong", type: "button", onclick: () => go(1) }, t("start")),
      external("https://github.com/signup", t("signUp"), "button"),
      h("button", { class: "button quiet", type: "button", onclick: () => go(3) }, t("haveBoth"))),
  ].filter(Boolean);
  const repoPage = () => guide(t("repoTitle"), t("repoLead"), t("repoSteps"), external(REPO_URL, t("openRepo")));
  const tokenPage = () => guide(t("tokenTitle"), t("tokenLead"), t("tokenSteps"), external(tokenUrl(), t("openToken")));

  const connectPage = () => {
    const remember = () => {
      for (const input of form.querySelectorAll("input")) typed[input.name] = input.value;
      const { owner, repo, branch } = typed;
      prefs.set("setup-fields", JSON.stringify({ owner, repo, branch }));
    };
    const form = h("form", { class: "form", novalidate: true, oninput: remember, onsubmit: async (e) => {
      e.preventDefault();
      remember();
      const { fields, errors } = readFields(typed);
      const first = showErrors(form, errors);
      if (first) return first.focus();
      const button = form.querySelector("[type=submit]");
      button.disabled = true; button.textContent = t("testing");
      message.replaceChildren();
      try {
        const account = await testConnection(fields);
        typed.token = "";
        prefs.remove("setup-step"); prefs.remove("setup-fields");
        await onConnected(account);
      } catch (error) {
        button.disabled = false; button.textContent = t("connect");
        const text = error.code ? t(error.code, error.branch) : t("connOther");
        message.replaceChildren(h("p", { class: "form-error" }, icon("error"), h("span", {}, text)));
        if (error.field) showErrors(form, { [error.field]: null });
        message.scrollIntoView({ block: "center" });
      }
    } },
      field("owner", typed.owner, { hint: true }), field("repo", typed.repo), field("branch", typed.branch, { hint: true }), field("token", typed.token, { hint: true, secret: true }));
    const message = h("div", { role: "alert" });
    form.append(message, nav(h("button", { class: "button strong", type: "submit" }, t("connect"))));
    return [h("h1", { tabindex: "-1" }, t("connectTitle")), h("p", { class: "lead" }, t("connectLead")), h("p", { class: "small" }, t("sharedHost")), form];
  };
  draw();
}

export function field(name, value, { hint, secret, label } = {}) {
  return h("div", { class: "field" },
    h("label", { for: `f-${name}` }, label ?? t(`f_${name}`)),
    h("input", { id: `f-${name}`, name, type: "text", class: secret && "secret", value, dir: "ltr", autocomplete: "off", autocapitalize: "none", autocorrect: "off", spellcheck: "false", "aria-describedby": `f-${name}-note` }),
    h("p", { class: "field-note", id: `f-${name}-note` }, hint && t(`f_${name}_hint`)));
}

// Marks wrong fields and returns the first one. A null message only marks it.
export function showErrors(form, errors) {
  let first = null;
  for (const input of form.querySelectorAll("input")) {
    const wrong = input.name in errors;
    input.setAttribute("aria-invalid", String(wrong));
    const note = form.querySelector(`#f-${input.name}-note`);
    if (!note) continue;
    note.classList.toggle("wrong", wrong && Boolean(errors[input.name]));
    if (wrong && errors[input.name]) note.textContent = t(errors[input.name]);
    else note.textContent = ["owner", "branch", "token"].includes(input.name) ? t(`f_${input.name}_hint`) : "";
    if (wrong) first ??= input;
  }
  return first;
}
