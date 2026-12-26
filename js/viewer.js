// One photo, full screen.
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { t } from "./i18n.js";

const dialog = document.getElementById("viewer");

export function openViewer({ src, attachment, onDownload, onRemove, onRetry }) {
  const tool = (name, label, run) => h("button", { class: "icon-button", type: "button", "aria-label": label, title: label, onclick: run }, icon(name, 22));
  dialog.setAttribute("aria-label", attachment.name);
  dialog.replaceChildren(
    h("div", { class: "editor-top" }, tool("back", t("back"), () => dialog.close()),
      h("span", { class: "editor-status" }, h("bdi", {}, attachment.name)),
      onRetry && tool("upload", t("tryAgain"), () => { dialog.close(); onRetry(); }),
      tool("download", t("downloadFile"), onDownload),
      tool("trash", t("removeFile"), () => { dialog.close(); onRemove(); })),
    h("img", { src, alt: attachment.name }));
  dialog.showModal();
}
