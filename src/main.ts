import "./style.css";
import { renderApp } from "./ui/app";
const root = document.querySelector<HTMLDivElement>("#app");
if (!root) throw new Error("Application root not found");
renderApp(root);
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, {
      scope: import.meta.env.BASE_URL
    }).catch(error => console.warn("WEB-VM offline shell could not be registered:", error));
  });
}
