import { h } from "./dom.js";
const box = document.getElementById("toast");
let timer;
export function toast(message, action) {
  clearTimeout(timer);
  // An open dialog covers the page, so the message goes inside the top one.
  ([...document.querySelectorAll("dialog[open]")].at(-1) ?? document.body).append(box);
  const hide = () => box.classList.remove("show");
  box.replaceChildren(h("span", { dir: "auto" }, message));
  if (action) box.append(h("button", { type: "button", onclick: () => { hide(); action.run(); } }, action.label));
  box.classList.add("show");
  if (!action?.stay) timer = setTimeout(hide, action ? 7000 : 5000);
}
// Call before a dialog closes so a message inside it stays visible.
export const rescueToast = (dialog) => { if (dialog.contains(box)) document.body.append(box); };
