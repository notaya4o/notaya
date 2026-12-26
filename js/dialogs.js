import { h } from "./dom.js";
import { t } from "./i18n.js";

const dialog = document.getElementById("confirm");

// Resolves with true only when the person chooses the action itself.
export function ask({ title, text, action }) {
  return new Promise((resolve) => {
    const finish = (answer) => { dialog.onclose = null; dialog.close(); resolve(answer); };
    dialog.setAttribute("aria-labelledby", "confirm-title");
    dialog.replaceChildren(h("h2", { id: "confirm-title" }, title), h("p", {}, text),
      h("div", { class: "button-row" },
        h("button", { class: "button", type: "button", autofocus: true, onclick: () => finish(false) }, t("cancel")),
        h("button", { class: "button strong", type: "button", onclick: () => finish(true) }, action)));
    dialog.onclose = () => { dialog.onclose = null; resolve(false); };
    dialog.showModal();
  });
}
