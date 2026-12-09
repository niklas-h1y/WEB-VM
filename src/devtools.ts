type WebVmLogEntry = { time: string; level: "log" | "warn" | "error"; message: string };

type WebVmTools = {
  help: () => void;
  diagnostics: () => Record<string, unknown>;
  copyDiagnostics: () => Promise<string>;
  resources: () => Array<Record<string, unknown>>;
  debug: () => Promise<unknown>;
  eruda: () => Promise<unknown>;
};

declare global {
  interface Window { WEBVM?: WebVmTools; eruda?: { init: (options?: unknown) => void; show?: () => void; hide?: () => void; destroy?: () => void; }
    __WEBVM_ERRORS__?: string[];
    __WEBVM_LOGS__?: WebVmLogEntry[];
  }
}

const errors: string[] = [];
const logHistory: WebVmLogEntry[] = window.__WEBVM_LOGS__ ?? [];
window.__WEBVM_LOGS__ = logHistory;

function captureConsole(): void {
  for (const level of ["log", "warn", "error"] as const) {
    const original = console[level].bind(console);
    (console as unknown as Record<string, (...args: unknown[]) => void>)[level] = (...args: unknown[]) => {
      const entry: WebVmLogEntry = {
        time: new Date().toLocaleTimeString(),
        level,
        message: args.map(value => {
          if (typeof value === "string") return value;
          try { return value instanceof Error ? value.stack || value.message : JSON.stringify(value); }
          catch { return String(value); }
        }).join(" "),
      };
      logHistory.push(entry);
      if (logHistory.length > 300) logHistory.shift();
      window.dispatchEvent(new CustomEvent("webvm:console", { detail: entry }));
      original(...args);
    };
  }
}
let erudaPromise: Promise<unknown> | undefined;
const safe = (value: unknown) => { try { return String(value); } catch { return "[unavailable]"; } };

function resourceSnapshot(): Array<Record<string, unknown>> {
  return performance.getEntriesByType("resource").map(entry => {
    const item = entry as PerformanceResourceTiming;
    return {
      name: item.name,
      initiatorType: item.initiatorType,
      durationMs: Math.round(item.duration),
      transferSize: item.transferSize || null,
      encodedBodySize: item.encodedBodySize || null,
    };
  });
}

function collectDiagnostics(): Record<string, unknown> {
  const wasm = typeof WebAssembly !== "undefined";
  let wasmBasic = false;
  try { wasmBasic = wasm && WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0])); } catch {}
  const scripts = Array.from(document.scripts).map(script => script.src || "[inline]");
  const stylesheets = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')).map(link => link.href);
  const sw = navigator.serviceWorker?.controller?.scriptURL ?? "none";
  const active = document.querySelector("#vm-status")?.textContent ?? "not in VM workspace";
  return {
    capturedAt: new Date().toISOString(),
    page: location.href,
    origin: location.origin,
    baseURI: document.baseURI,
    online: navigator.onLine,
    userAgent: navigator.userAgent,
    language: navigator.language,
    viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
    platform: navigator.platform,
    hardwareConcurrency: navigator.hardwareConcurrency ?? null,
    deviceMemoryGB: (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null,
    wasm: { available: wasm, basicModuleValid: wasmBasic, instantiateStreaming: typeof WebAssembly?.instantiateStreaming === "function" },
    globals: { V86: typeof window.V86, V86Starter: typeof window.V86Starter, eruda: typeof window.eruda },
    serviceWorkerController: sw,
    vmStatusText: active,
    scripts,
    stylesheets,
    errors: [...errors],
    resources: resourceSnapshot(),
  };
}

function loadEruda(): Promise<unknown> {
  if (window.eruda) { window.eruda.init(); window.eruda.show?.(); return Promise.resolve(window.eruda); }
  if (erudaPromise) return erudaPromise;
  erudaPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/eruda@3.4.3/eruda.min.js";
    script.crossOrigin = "anonymous";
    script.onload = () => {
      if (!window.eruda) { reject(new Error("Eruda script loaded but its API was not found.")); return; }
      window.eruda.init({ tool: ["console", "elements", "network", "resources", "info", "snippets"] });
      window.eruda.show?.();
      resolve(window.eruda);
    };
    script.onerror = () => { erudaPromise = undefined; reject(new Error("Could not load Eruda from jsDelivr. Check connectivity or content blockers.")); };
    document.head.appendChild(script);
  });
  return erudaPromise;
}

export function installWebVmDevTools(): void {
  if (window.WEBVM) return;
  captureConsole();
  window.addEventListener("error", event => {
    const target = event.target;
    const message = target instanceof HTMLElement
      ? "Resource error: " + ((target as HTMLElement & { src?: string; href?: string }).src || (target as HTMLElement & { src?: string; href?: string }).href || target.tagName)
      : "JavaScript error: " + [event.message, event.filename, event.lineno, event.colno].join(" | ");
    errors.push(message);
    if (errors.length > 100) errors.shift();
    const entry: WebVmLogEntry = { time: new Date().toLocaleTimeString(), level: "error", message };
    logHistory.push(entry);
    if (logHistory.length > 300) logHistory.shift();
    window.dispatchEvent(new CustomEvent("webvm:console", { detail: entry }));
  }, true);
  window.addEventListener("unhandledrejection", event => {
    const message = "Unhandled rejection: " + safe((event.reason as Error)?.stack || event.reason);
    errors.push(message);
    if (errors.length > 100) errors.shift();
    const entry: WebVmLogEntry = { time: new Date().toLocaleTimeString(), level: "error", message };
    logHistory.push(entry);
    if (logHistory.length > 300) logHistory.shift();
    window.dispatchEvent(new CustomEvent("webvm:console", { detail: entry }));
  });
  window.WEBVM = {
    help: () => {
      console.table([
        { command: "WEBVM.help()", description: "Show this command list" },
        { command: "WEBVM.diagnostics()", description: "Return browser, runtime and error diagnostics" },
        { command: "await WEBVM.copyDiagnostics()", description: "Copy diagnostics to clipboard" },
        { command: "await WEBVM.debug()", description: "Load and open Eruda mobile developer console" },
        { command: "WEBVM.resources()", description: "List loaded resource URLs and transfer sizes" },
      ]);
    },
    diagnostics: () => {
      const result = collectDiagnostics();
      console.log("WEB-VM diagnostics", result);
      return result;
    },
    copyDiagnostics: async () => {
      const text = JSON.stringify(collectDiagnostics(), null, 2);
      await navigator.clipboard.writeText(text);
      console.info("WEB-VM diagnostics copied to clipboard.");
      return text;
    },
    resources: () => {
      const result = resourceSnapshot();
      console.table(result);
      return result;
    },
    debug: loadEruda,
    eruda: loadEruda,
  };
  console.info("WEB-VM developer tools ready. Run WEBVM.help() for commands.");
}
