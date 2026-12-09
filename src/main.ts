import "./style.css";
import { installWebVmDevTools } from "./devtools";
installWebVmDevTools();
import { renderApp } from "./ui/app";
const root = document.querySelector<HTMLDivElement>("#app");
if (!root) throw new Error("Application root not found");
renderApp(root);
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  window.addEventListener("load", () => {
    const manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    const appBase = manifestLink ? new URL(".", manifestLink.href) : new URL("./", location.href);
    navigator.serviceWorker.register(new URL("sw.js", appBase).href, {
      scope: appBase.pathname
    }).catch(error => console.warn("WEB-VM offline shell could not be registered:", error));
  });
}
