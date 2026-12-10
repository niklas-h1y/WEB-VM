import { V86Engine } from "../emulator/v86-engine";
import { deleteMachine, getIso, getMachines, putMachine, type MachineRecord } from "../services/database";
import { formatBytes, importIso, listIsos, removeIso } from "../services/iso-manager";

const icon = (name: string) => ({monitor:"▣",disc:"◉",plus:"+",play:"▶",stop:"■",refresh:"↻",expand:"⛶",trash:"⌫",cpu:"⌁",memory:"▤",folder:"▱"}[name] ?? "•");
const uid = () => crypto.randomUUID();
let engine: V86Engine | undefined;
let activeMachine: MachineRecord | undefined;
let activeIsoFileName = "";
let activeIsoSize = 0;
let vmStage = "Idle";
let selectedIso = "";
let paused = false;
let root: HTMLElement;
let debugConsoleCleanup: (() => void) | undefined;
let fullscreenChangeCleanup: (() => void) | undefined;
let autosaveTimer: number | undefined;
type AppSettings = { theme: "dark" | "light" | "system"; autoSave: boolean; autoSaveMinutes: number; vramMb: 8 | 16 | 32; displayResolution: "native" | "800x600" };
const SETTINGS_KEY = "web-vm-settings";
const defaultSettings: AppSettings = { theme: "dark", autoSave: true, autoSaveMinutes: 5, vramMb: 16, displayResolution: "800x600" };
function readSettings(): AppSettings { try { const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as Partial<AppSettings>; return { ...defaultSettings, ...saved, vramMb: ([8,16,32].includes(Number(saved.vramMb)) ? Number(saved.vramMb) : defaultSettings.vramMb) as AppSettings["vramMb"], displayResolution: saved.displayResolution === "native" ? "native" : "800x600" }; } catch { return { ...defaultSettings }; } }
let settings = readSettings();
function persistSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); applyTheme(); }
function applyTheme() { const light = settings.theme === "light" || (settings.theme === "system" && window.matchMedia?.("(prefers-color-scheme: light)").matches); document.documentElement.dataset.theme = light ? "light" : "dark"; }
const el = (selector: string) => root.querySelector<HTMLElement>(selector);
const memoryLabel = (mb: number) => mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`;
const architectureLabel = (machine: MachineRecord) => machine.architecture === "x86_64" ? "x86-64 · 64-bit" : "x86 · 32-bit";
const esc = (value: string) => value.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
function setStatus(status: string) {
  const node = el("#vm-status"); if (node) node.textContent = status;
  const pill = el("#status-pill"); if (pill) { pill.textContent = status; pill.className = "status-pill " + (status === "Running" ? "online" : ""); }
}
function notify(message: string, error = false, context = "") {
  const node = el("#toast"); if (!node) return;
  node.replaceChildren();
  node.className = "toast show" + (error ? " error" : "");
  const text = document.createElement("span");
  text.textContent = message;
  node.append(text);
  if (error) {
    const report = [context, "Error: " + message].filter(Boolean).join("\n");
    if (context) {
      const details = document.createElement("details");
      details.className = "toast-details";
      const summary = document.createElement("summary");
      summary.textContent = "More diagnostic information";
      const pre = document.createElement("pre");
      pre.textContent = context;
      details.append(summary, pre);
      node.append(details);
    }
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "toast-copy";
    copy.textContent = "Copy error";
    copy.setAttribute("aria-label", "Copy error message including OS file name");
    copy.addEventListener("click", async event => {
      event.preventDefault();
      event.stopPropagation();
      // Try the synchronous copy command while the click's user activation
      // is still active; this is often more reliable on mobile browsers.
      const area = document.createElement("textarea");
      area.value = report;
      area.setAttribute("readonly", "");
      area.setAttribute("aria-label", "Error details to copy");
      area.style.position = "fixed";
      area.style.left = "8px";
      area.style.bottom = "8px";
      area.style.width = "1px";
      area.style.height = "1px";
      area.style.opacity = "0.01";
      document.body.append(area);
      area.focus();
      area.select();
      let copied = false;
      try { copied = document.execCommand("copy"); } catch { copied = false; }
      area.remove();
      if (copied) {
        copy.textContent = "Copied!";
        return;
      }
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(report);
          copy.textContent = "Copied!";
          return;
        }
      } catch { /* Use manual copy fallback below. */ }
      window.prompt("Copy this VM error (including the OS filename):", report);
      copy.textContent = "Select text to copy";
    });
    node.append(copy);
  }
  window.setTimeout(() => node.classList.remove("show"), error ? 20000 : 8000);
}


function vmDiagnostics(stage: string, error?: unknown): string {
  const machine = activeMachine;
  const lines = [
    "Stage: " + stage,
    "OS file: " + (activeIsoFileName || "unknown"),
    "ISO size: " + (activeIsoSize ? formatBytes(activeIsoSize) + " (" + activeIsoSize + " bytes)" : "unknown"),
    "Machine: " + (machine?.name ?? "unknown"),
    "Architecture: " + (machine?.architecture === "x86_64" ? "x86_64 (64-bit)" : "x86 (32-bit)"),
    "Configured guest RAM: " + (machine ? memoryLabel(machine.ram) : "unknown"),
    "Effective guest RAM: " + (machine ? (machine.ram >= 512 ? "512 MB" : "256 MB") : "unknown"),
    "Virtual disk: " + (machine?.diskSize ? machine.diskSize + " MB" : "unknown"),
    "Browser: " + navigator.userAgent,
    "Platform: " + (navigator.platform || "unknown"),
    "Online: " + navigator.onLine,
    "Secure context: " + window.isSecureContext,
    "Page: " + location.href,
    "Time: " + new Date().toISOString(),
  ];
  if (error instanceof Error) {
    lines.push("Error type: " + error.name);
    if (error.stack) lines.push("Stack: " + error.stack);
  } else if (error !== undefined) {
    lines.push("Error detail: " + String(error));
  }
  return lines.join("\n");
}

type DebugEntry = { time: string; level: "log" | "warn" | "error"; message: string };
function debugConsoleMarkup() {
  return `<section class="debug-console" aria-label="Virtual machine debug console">
    <div class="debug-console-head">
      <div><strong>DEBUG CONSOLE</strong><small>Browser logs, warnings, errors and VM events</small></div>
      <div class="debug-console-actions"><button class="btn btn-ghost" data-debug-action="clear">Clear</button><button class="btn btn-ghost" data-debug-action="copy">Copy logs</button></div>
    </div>
    <div class="debug-console-output" id="debug-console-output" role="log" aria-live="polite"><div class="debug-empty">Console is ready. Start the VM to see emulator output.</div></div>
  </section>`;
}
function bindDebugConsole() {
  debugConsoleCleanup?.();
  const output = el("#debug-console-output");
  if (!output) return;
  const append = (entry: DebugEntry) => {
    output.querySelector(".debug-empty")?.remove();
    const row = document.createElement("div");
    row.className = "debug-line " + entry.level;
    const time = document.createElement("time");
    time.textContent = entry.time;
    const level = document.createElement("b");
    level.textContent = entry.level.toUpperCase();
    const message = document.createElement("span");
    message.textContent = entry.message;
    row.append(time, level, message);
    output.append(row);
    while (output.childElementCount > 300) output.firstElementChild?.remove();
    output.scrollTop = output.scrollHeight;
  };
  const history = (window as Window & { __WEBVM_LOGS__?: DebugEntry[] }).__WEBVM_LOGS__ ?? [];
  history.slice(-100).forEach(append);
  const onConsole = (event: Event) => append((event as CustomEvent<DebugEntry>).detail);
  window.addEventListener("webvm:console", onConsole);
  root.querySelectorAll<HTMLButtonElement>("[data-debug-action]").forEach(button => button.addEventListener("click", async () => {
    if (button.dataset.debugAction === "clear") {
      output.replaceChildren();
      const empty = document.createElement("div");
      empty.className = "debug-empty";
      empty.textContent = "Console cleared. New messages will appear here.";
      output.append(empty);
      const logs = (window as Window & { __WEBVM_LOGS__?: DebugEntry[] }).__WEBVM_LOGS__;
      if (logs) logs.length = 0;
    }
    if (button.dataset.debugAction === "copy") {
      const logs = (window as Window & { __WEBVM_LOGS__?: DebugEntry[] }).__WEBVM_LOGS__ ?? [];
      try { await navigator.clipboard.writeText(logs.map(item => `[${item.time}] [${item.level.toUpperCase()}] ${item.message}`).join("\\n")); notify("Debug logs copied."); }
      catch { notify("Could not access clipboard.", true); }
    }
  }));
  debugConsoleCleanup = () => window.removeEventListener("webvm:console", onConsole);
}

type VirtualKey = { label: string; key: string; code: string; wide?: boolean };
const keyboardRows: VirtualKey[][] = [
  ["Escape","F1","F2","F3","F4","F5","F6","F7","F8","F9","F10","F11","F12"].map((key,i)=>({label:i===0?"Esc":key,key,code:key})),
  [...["1","2","3","4","5","6","7","8","9","0","-","="].map((key,i)=>({label:key,key,code:i<10?"Digit"+key: i===10?"Minus":"Equal"})),{label:"⌫",key:"Backspace",code:"Backspace",wide:true}],
  [{label:"Tab",key:"Tab",code:"Tab",wide:true},..."qwertyuiop".split("").map(key=>({label:key,key,code:"Key"+key.toUpperCase()})),{label:"[",key:"[",code:"BracketLeft"},{label:"]",key:"]",code:"BracketRight"},{label:";",key:";",code:"Semicolon"},{label:"\'",key:"\'",code:"Quote"}],
  [{label:"Ctrl",key:"Control",code:"ControlLeft",wide:true},{label:"Caps",key:"CapsLock",code:"CapsLock",wide:true},..."asdfghjkl".split("").map(key=>({label:key,key,code:"Key"+key.toUpperCase()})),{label:"Enter",key:"Enter",code:"Enter",wide:true}],
  [{label:"Shift",key:"Shift",code:"ShiftLeft",wide:true},..."zxcvbnm".split("").map(key=>({label:key,key,code:"Key"+key.toUpperCase()})),{label:",",key:",",code:"Comma"},{label:".",key:".",code:"Period"},{label:"/",key:"/",code:"Slash"},{label:"\\",key:"\\",code:"Backslash"},{label:"Shift",key:"Shift",code:"ShiftRight",wide:true}],
  [{label:"Ctrl",key:"Control",code:"ControlLeft",wide:true},{label:"Alt",key:"Alt",code:"AltLeft",wide:true},{label:"Space",key:" ",code:"Space",wide:true},{label:"←",key:"ArrowLeft",code:"ArrowLeft"},{label:"↑",key:"ArrowUp",code:"ArrowUp"},{label:"↓",key:"ArrowDown",code:"ArrowDown"},{label:"→",key:"ArrowRight",code:"ArrowRight"},{label:"Del",key:"Delete",code:"Delete",wide:true}]
];
function keyboardMarkup() {
  return `<section class="touch-keyboard"><div class="keyboard-head"><div><strong>ON-SCREEN KEYBOARD</strong><small>Tap keys to send input to the guest</small></div><button class="btn btn-ghost keyboard-toggle" data-action="toggle-keyboard" aria-expanded="false">⌨ Show keyboard</button></div><span id="touch-keyboard-target" class="phone_keyboard" aria-hidden="true" tabindex="-1"></span><div class="keyboard-keys" id="touch-keys" hidden>${keyboardRows.map(row=>`<div class="key-row">${row.map(k=>`<button type="button" class="virtual-key${k.wide?" wide":""}" data-vkey="${esc(k.key)}" data-vcode="${k.code}">${esc(k.label)}</button>`).join("")}</div>`).join("")}</div></section>`;
}
const heldVirtualModifiers = new Set<string>();
const keyCodes: Record<string,number> = {Escape:27,Tab:9,Backspace:8,Enter:13,Shift:16,Control:17,Alt:18,CapsLock:20,Delete:46,ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40,Space:32,Minus:189,Equal:187,BracketLeft:219,BracketRight:221,Comma:188,Period:190};
function sendVirtualKey(type:"keydown"|"keyup", key:string, code:string) {
  const modifier = key==="Control"||key==="Alt"||key==="Shift";
  if(type==="keydown" && modifier) heldVirtualModifiers.add(key);
  if(type==="keyup" && modifier) heldVirtualModifiers.delete(key);
  let value=key;
  if(key.length===1 && heldVirtualModifiers.has("Shift")) value=/[a-z]/i.test(key)?key.toUpperCase():({"1":"!","2":"@","3":"#","4":"$","5":"%","6":"^","7":"&","8":"*","9":"(","0":")","-":"_","=":"+",",":"<",".":">"}[key]??key);
  const event=new KeyboardEvent(type,{key:value,code,bubbles:true,cancelable:true,composed:true,ctrlKey:heldVirtualModifiers.has("Control"),altKey:heldVirtualModifiers.has("Alt"),shiftKey:heldVirtualModifiers.has("Shift")});
  const numeric=keyCodes[code]??(code.startsWith("Key")?code.charCodeAt(3):code.startsWith("Digit")?code.charCodeAt(5):key.length===1?key.toUpperCase().charCodeAt(0):0);
  try { Object.defineProperty(event,"keyCode",{get:()=>numeric}); Object.defineProperty(event,"which",{get:()=>numeric}); } catch {}
  // Use v86's translated text-input adapter for printable characters. It
  // handles the guest's key press/release sequence and shifted characters.
  // Keep raw scan codes for navigation and control keys.
  if (engine && key.length === 1) {
    if (type === "keydown" && engine.sendText(value)) return;
    if (type === "keyup") return;
  }
  if (engine?.sendKey(code, type === "keydown")) return;
  const target=document.getElementById("touch-keyboard-target") ?? document.body;
  target.dispatchEvent(event);
}
function bindTouchKeyboard() {
  const panel = el("#touch-keys");
  const toggle = el(".keyboard-toggle");

  // Use click rather than pointer capture: mobile browsers reliably synthesize
  // click for taps, while pointer capture can retarget pointerup and lose key
  // releases on some touch screens.
  panel?.addEventListener("click", event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-vkey]");
    if (!button) return;
    event.preventDefault();

    const key = button.dataset.vkey ?? "";
    const code = button.dataset.vcode ?? "";
    const modifier = key === "Control" || key === "Alt" || key === "Shift";

    if (modifier) {
      if (heldVirtualModifiers.has(key)) {
        sendVirtualKey("keyup", key, code);
        button.classList.remove("pressed");
        button.setAttribute("aria-pressed", "false");
      } else {
        sendVirtualKey("keydown", key, code);
        button.classList.add("pressed");
        button.setAttribute("aria-pressed", "true");
      }
      return;
    }

    // A tap is a complete key press. Send both make and break codes in the
    // same trusted user-activation callback so BIOS boot prompts receive it.
    sendVirtualKey("keydown", key, code);
    sendVirtualKey("keyup", key, code);
    button.classList.add("pressed");
    window.setTimeout(() => button.classList.remove("pressed"), 110);
  });

  toggle?.addEventListener("click", () => {
    if (!panel) return;
    const opening = panel.hasAttribute("hidden");
    panel.toggleAttribute("hidden", !opening);
    toggle.setAttribute("aria-expanded", String(opening));
    toggle.textContent = opening ? "⌨ Hide keyboard" : "⌨ Show keyboard";
  });
}
let deferredInstallPrompt: (Event & {prompt:()=>Promise<void>;userChoice:Promise<{outcome:string}>}) | undefined;
let pwaInstallSetup = false;
function setupPwaInstall() {
  if (pwaInstallSetup) return;
  pwaInstallSetup = true;
  window.addEventListener("beforeinstallprompt",event=>{
    event.preventDefault();
    deferredInstallPrompt=event as typeof deferredInstallPrompt;
  });
  window.addEventListener("appinstalled",()=>{deferredInstallPrompt=undefined;notify("WEB-VM installed successfully.");});
}
async function installPwa() {
  if(deferredInstallPrompt){
    await deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt=undefined;
    return;
  }
  notify(/iphone|ipad|ipod/i.test(navigator.userAgent)?"To install, tap Share in Safari, then choose Add to Home Screen.":"Use your browser menu and choose Install app or Add to Home screen.");
}

function showWorkspace(machine: MachineRecord) {
  activeMachine = machine;
  root.innerHTML = `
    <div class="workspace">
      <header class="topbar"><button class="brand" data-action="home"><span class="brand-mark">W</span> WEB<span class="brand-muted">VM</span></button><div class="crumb">Virtual machines <span>/</span> ${esc(machine.name)}</div><div class="top-actions"><span id="status-pill" class="status-pill">Stopped</span><button class="btn btn-ghost" data-action="save">↓ Save</button><button class="icon-btn" title="Settings" data-action="settings">⚙</button><button class="icon-btn" title="Fullscreen" data-action="fullscreen">${icon("expand")}</button></div></header>
      <main class="vm-layout"><section class="display-panel"><div class="display-toolbar"><div><span class="live-dot"></span><strong>${esc(machine.name)}</strong><small> ${machine.architecture === "x86_64" ? "x86-64 · 64-bit" : "x86 · 32-bit"} virtual machine</small></div><div class="toolbar-actions"><button class="btn btn-ghost" data-action="restart">${icon("refresh")} Restart</button><button class="btn btn-ghost" data-action="pause" id="pause-control">Ⅱ Pause</button><button class="btn btn-ghost" data-action="stop">${icon("stop")} Stop</button><button class="btn btn-primary" data-action="start">${icon("play")} Start</button></div></div>
      <div class="vm-stage"><div class="screen-wrap"><div id="screen" class="screen"><div class="screen-placeholder"><div class="boot-symbol">W</div><h2>Your virtual machine is ready</h2><p>Start the machine to boot the selected ISO.</p><button class="btn btn-primary" data-action="start"> <span>▶</span> Start virtual machine</button></div></div></div>${keyboardMarkup()}</div>${debugConsoleMarkup()}<div id="screen-loading" class="screen-loading" hidden><div class="spinner"></div><strong>Starting virtual machine</strong><span>Loading firmware and preparing guest…</span></div></div>
      <div class="screen-footer"><span id="vm-status">Ready · powered off</span><span>Click inside the guest to capture keyboard input · <kbd>Ctrl</kbd> + <kbd>Alt</kbd> releases capture</span></div></section>
      <aside class="side-panel"><div class="side-heading">MACHINE DETAILS</div><div class="detail-card"><div class="detail-label">OPERATING SYSTEM IMAGE</div><strong id="active-iso">Loading…</strong><small>Boot device · CD/DVD or hard disk</small></div><div class="detail-card"><div class="detail-label">HARDWARE</div><div class="spec-row"><span>${icon("memory")} Memory</span><b>${memoryLabel(machine.ram >= 512 ? 512 : 256)}</b></div><div class="spec-row"><span>${icon("cpu")} Architecture</span><b>${architectureLabel(machine)}</b></div><div class="spec-row"><span>▣ Display</span><b>VGA</b></div><div class="spec-row"><span>▤ Virtual disk</span><b>${memoryLabel(machine.diskSize || 64)} · persistent</b></div></div><div class="notice"><strong>Compatibility note</strong><p>${machine.architecture === "x86_64" ? "64-bit mode uses the experimental v86_64 engine. Linux compatibility varies by distribution; this is not a full replacement for desktop virtualization." : "32-bit mode uses v86 and supports compatible legacy operating systems."} A ${memoryLabel(machine.diskSize || 64)} writable disk is saved locally when stopped. The current disk adapter keeps the disk buffer in memory while running, so very large disks can exhaust mobile memory. Guest networking is not configured.</p></div><div class="side-bottom"><button class="btn btn-danger-outline full" data-action="delete-machine">Delete virtual machine</button></div></aside></main><div id="toast" class="toast"></div>
    </div>`;
  bindWorkspace();
  bindTouchKeyboard();
  bindFullscreenControls();
  bindDebugConsole();
  startAutosaveLoop();
  void getIso(machine.isoId ?? "").then(iso => { const node=el("#active-iso"); if(node) node.textContent=iso?.name ?? "No ISO selected"; });
}
function bindWorkspace() {
  root.querySelectorAll<HTMLElement>("[data-action]").forEach(node => node.addEventListener("click", () => void workspaceAction(node.dataset.action ?? "")));
}
function bindFullscreenControls() {
  fullscreenChangeCleanup?.();
  const onChange = () => {
    const workspace = root.querySelector<HTMLElement>(".workspace");
    const active = document.fullscreenElement === workspace;
    const button = root.querySelector<HTMLButtonElement>('[data-action="fullscreen"]');
    if (button) {
      button.title = active ? "Exit fullscreen" : "Fullscreen";
      button.setAttribute("aria-label", button.title);
      button.textContent = active ? "⛶" : icon("expand");
    }
    workspace?.classList.toggle("is-fullscreen", active);
    if (active) {
      const panel = root.querySelector<HTMLElement>("#touch-keys");
      const toggle = root.querySelector<HTMLButtonElement>(".keyboard-toggle");
      panel?.removeAttribute("hidden");
      if (toggle) {
        toggle.textContent = "⌨ Hide keyboard";
        toggle.setAttribute("aria-expanded", "true");
      }
    }
  };
  document.addEventListener("fullscreenchange", onChange);
  fullscreenChangeCleanup = () => document.removeEventListener("fullscreenchange", onChange);
}
async function toggleWorkspaceFullscreen() {
  const workspace = root.querySelector<HTMLElement>(".workspace");
  if (!workspace) return;
  if (document.fullscreenElement) {
    await document.exitFullscreen();
    return;
  }
  const fullscreenTarget = workspace as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
  if (fullscreenTarget.requestFullscreen) {
    await fullscreenTarget.requestFullscreen({ navigationUI: "hide" });
  } else if (fullscreenTarget.webkitRequestFullscreen) {
    await fullscreenTarget.webkitRequestFullscreen();
  } else {
    notify("Fullscreen is not supported by this browser.", true);
  }
}
async function workspaceAction(action: string) {
  const currentMachine = activeMachine;
  if (!currentMachine) return;
  try {
    if (action === "home") { if(engine) { await engine.save(); await engine.stop(); } engine=undefined; clearAutosaveLoop(); activeMachine=undefined; await renderDashboard(); }
    if (action === "start") await startVm();
    if (action === "stop") { if(engine) { await engine.save(); await engine.stop(); } engine=undefined; clearAutosaveLoop(); paused=false; setStatus("Stopped"); notify("Virtual disk saved in this browser."); }
    if (action === "pause") { if(engine) await engine.pause(); paused=true; setStatus("Paused"); const b=el("#pause-control"); if(b){b.dataset.action="resume";b.textContent="▶ Resume";} }
    if (action === "resume") { if(engine) await engine.resume(); paused=false; setStatus("Running"); const b=el("#pause-control"); if(b){b.dataset.action="pause";b.textContent="Ⅱ Pause";} }
    if (action === "restart") { if (engine) { engine.restart(); paused=false; setStatus("Restarting"); const b=el("#pause-control"); if(b){b.dataset.action="pause";b.textContent="Ⅱ Pause";} } else await startVm(); }
    if (action === "fullscreen") await toggleWorkspaceFullscreen();
    if (action === "save") { if(!engine) throw new Error("Start the virtual machine before saving the virtual disk."); await engine.save(); notify("Virtual disk saved in this browser."); }
    if (action === "settings") showWorkspaceSettings();
    if (action === "delete-machine") {
      if (!confirm("Delete this virtual machine? This cannot be undone.")) return;
      const machineId = currentMachine.id; if(engine) await engine.save(); if(engine) await engine.stop(); engine=undefined; clearAutosaveLoop(); await deleteMachine(machineId); activeMachine=undefined; await renderDashboard();
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : "Something went wrong.";
    notify(message, true, vmDiagnostics(vmStage, e));
  }
}
async function startVm() {
  if (!activeMachine) return;
  const machine = activeMachine;
  vmStage = "Reading machine and ISO from browser storage";
  const iso = machine.isoId ? await getIso(machine.isoId) : undefined;
  if (!iso) throw new Error("This machine has no available ISO. Import an ISO and create a new machine.");
  activeIsoFileName = iso.name;
  activeIsoSize = iso.size;
  if(engine) await engine.stop(); paused=false; engine = new V86Engine();
  const screen = el("#screen"); if (!screen) throw new Error("Display surface not found.");
  screen.innerHTML = '<div style="white-space:pre;font:14px monospace;line-height:14px"></div><canvas style="display:none"></canvas>';
  setStatus("Loading");
  vmStage = "Loading emulator and reading ISO";
  screen.dataset.displayResolution = settings.displayResolution;
  await engine.start({ screen, iso: iso.blob, isoName: iso.name, vgaMemoryMb: settings.vramMb, machine, onStatus: status => { vmStage = status; setStatus(status); console.log("[VM]", status); }, onError: message => { console.error("[VM]", message); notify(message, true, vmDiagnostics(vmStage, message)); } });
  startAutosaveLoop();
  const pauseButton=el("#pause-control"); if(pauseButton){pauseButton.dataset.action="pause";pauseButton.textContent="Ⅱ Pause";}
  await putMachine({...machine,lastUsed:Date.now()});
  notify("Emulator started. The guest BIOS is booting.");
}
async function renderDashboard() {
  const [isos, machines] = await Promise.all([listIsos(),getMachines()]);
  root.innerHTML = `
    <div class="app-shell"><aside class="sidebar"><div class="brand"><span class="brand-mark">W</span> WEB<span class="brand-muted">VM</span></div><div class="nav-caption">WORKSPACE</div><a class="nav-item active"><span>▦</span> Overview</a><a class="nav-item" href="#machines"><span>▣</span> Virtual machines <em>${machines.length}</em></a><a class="nav-item" href="#isos"><span>◉</span> ISO library <em>${isos.length}</em></a><div class="sidebar-bottom"><div class="engine-badge"><span class="live-dot"></span><div><b>Dual emulation engines</b><small>WebAssembly · x86 / x86-64</small></div></div><small class="version">WEB-VM · BROWSER EDITION</small></div></aside>
    <main class="main-content"><header class="topbar"><div class="mobile-brand">WEB<span>VM</span></div><div class="breadcrumb">Workspace <span>/</span> Overview</div><div class="top-actions"><span class="local-badge">● Local storage</span><button class="btn btn-ghost" data-action="settings">⚙ Settings</button><button class="btn btn-ghost" data-action="about">About / Dev</button><button class="btn btn-ghost install-app-btn" data-action="install-app">＋ Install app</button></div></header>
    <div class="page-content"><section class="welcome"><div><div class="eyebrow">YOUR PERSONAL VIRTUAL LAB</div><h1>Virtual machines,<br><span>without the hardware.</span></h1><p>Boot compatible operating systems directly in your browser.</p></div><div class="welcome-art"><div class="art-orbit orbit-one"></div><div class="art-orbit orbit-two"></div><div class="art-chip">W</div><div class="art-caption">x86 / WASM</div></div></section>
    <section class="stats-grid"><div class="stat-card"><div class="stat-icon">▣</div><div><small>VIRTUAL MACHINES</small><strong>${machines.length}</strong><span>In your workspace</span></div></div><div class="stat-card"><div class="stat-icon">◉</div><div><small>IMPORTED BOOT IMAGES</small><strong>${isos.length}</strong><span>Stored in this browser</span></div></div><div class="stat-card"><div class="stat-icon">⌁</div><div><small>EMULATION ENGINE</small><strong class="stat-text">v86</strong><span>32-bit x86 architecture</span></div></div></section>
    <section class="section-block" id="machines"><div class="section-title"><div><div class="eyebrow">YOUR ENVIRONMENT</div><h2>Virtual machines <span class="count">${machines.length}</span></h2></div><button class="btn btn-primary" data-action="create">＋ Create virtual machine</button></div>
    ${machines.length ? '<div class="machine-grid">'+machines.sort((a,b)=>b.lastUsed-a.lastUsed).map(m=>`<article class="machine-card"><div class="machine-card-top"><div class="machine-icon">▣</div><span class="machine-state">● Powered off</span></div><h3>${esc(m.name)}</h3><p> ${m.architecture === "x86_64" ? "x86-64 · 64-bit" : "x86 · 32-bit"} virtual machine</p><div class="machine-meta"><span>▤ ${memoryLabel(m.ram >= 512 ? 512 : 256)} RAM</span><span>◉ ISO attached</span></div><button class="btn btn-secondary full" data-open="${m.id}">Open machine <span>→</span></button></article>`).join("")+'</div>' : '<div class="empty-state"><div class="empty-icon">▣</div><h3>No virtual machines yet</h3><p>Create a machine and attach a bootable ISO to get started.</p><button class="btn btn-secondary" data-action="create">＋ Create your first VM</button></div>'}
    </section>
    <section class="section-block" id="isos"><div class="section-title"><div><div class="eyebrow">BOOT MEDIA</div><h2>ISO library <span class="count">${isos.length}</span></h2></div><button class="btn btn-secondary" data-action="import">＋ Import image</button></div>
    <div class="upload-zone" id="drop-zone" role="button" tabindex="0" aria-label="Choose an ISO file or drop it here"><input type="file" id="iso-input" accept=".iso,.img,application/octet-stream" hidden><div class="upload-icon">⇧</div><div><strong>Drop an ISO or IMG image here</strong><p>or <button class="text-button" data-action="import">browse files</button> on your computer</p></div><span class="upload-hint">ISO installers and raw IMG disks · Stored locally</span></div><div id="upload-progress" class="progress-wrap" hidden><div class="progress-label"><span id="progress-name">Importing…</span><b id="progress-value">0%</b></div><div class="progress-track"><div id="progress-bar"></div></div></div>
    ${isos.length ? '<div class="iso-list">'+isos.map(i=>`<div class="iso-row"><div class="iso-file-icon">▤</div><div class="iso-info"><strong>${esc(i.name)}</strong><small>${formatBytes(i.size)} · Added ${new Date(i.addedAt).toLocaleDateString()}</small></div><span class="iso-ready">Ready</span><button class="icon-btn remove-iso" data-remove="${i.id}" title="Remove ISO">⌫</button></div>`).join("")+'</div>' : '<div class="iso-empty">Your imported ISO images will appear here.</div>'}
    </section><footer class="footer"><span>WEB-VM · Browser-based x86 emulation</span><span>ISO and IMG images remain on this device</span></footer></div></main><div id="toast" class="toast"></div></div>
    <dialog id="create-dialog" class="modal"><form id="create-form"><div class="modal-head"><div><div class="eyebrow">NEW ENVIRONMENT</div><h2>Create virtual machine</h2></div><button type="button" class="icon-btn" data-action="close-modal">×</button></div><label>Machine name<input name="name" required maxlength="48" placeholder="e.g. Debian Lab" value="My Virtual Machine"></label><label>Boot image<select name="iso" required>${isos.map(i=>`<option value="${i.id}">${esc(i.name)} · ${formatBytes(i.size)}</option>`).join("")}</select></label><label>Architecture<select name="architecture" id="machine-architecture"><option value="x86" selected>32-bit x86 · Legacy systems</option><option value="x86_64">64-bit x86-64 · Experimental Linux support</option></select></label><label>Memory allocation<select name="ram" id="machine-ram"><option value="256">256 MB · lower memory</option><option value="512" selected>512 MB · recommended maximum</option></select></label><label>Virtual disk size<select name="disk-size" id="machine-disk-size"><option value="64">64 MB</option><option value="256">256 MB</option><option value="512" selected>512 MB</option><option value="1024">1 GB (1024 MB)</option><option value="custom">Custom size…</option></select></label><label id="custom-disk-size-wrap" hidden>Custom disk size (MB)<input id="machine-disk-size-custom" name="disk-size-custom" type="number" min="16" max="8192" step="1" value="512" inputmode="numeric"></label><p class="modal-note">Choose an ISO to boot installation media onto a new virtual disk, or an IMG to boot an existing raw disk image. IMG imports are limited to 512 MB because the writable disk is loaded into memory.</p><p class="modal-note" id="architecture-note">32-bit mode supports compatible legacy operating systems. Choose 64-bit for compatible modern Linux ISOs; support is experimental and depends on the distribution.</p><div class="modal-actions"><button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit" ${isos.length ? "" : "disabled"}>Create machine →</button></div></form></dialog>`;
  bindDashboard();
}



function showWorkspaceSettings() {
  root.querySelector("#workspace-settings-dialog")?.remove();
  const dialog = document.createElement("dialog");
  dialog.id = "workspace-settings-dialog";
  dialog.className = "modal settings-modal";
  dialog.innerHTML = `
    <div class="modal-head"><div><div class="eyebrow">WEB-VM PREFERENCES</div><h2>Settings</h2></div><button type="button" class="icon-btn" data-settings-close>×</button></div>
    <section><h3>Appearance</h3><label class="setting-row"><span><strong>Site theme</strong><small>Dark, light, or follow your device.</small></span><select id="setting-theme"><option value="dark" ${settings.theme==="dark"?"selected":""}>Dark</option><option value="light" ${settings.theme==="light"?"selected":""}>Light</option><option value="system" ${settings.theme==="system"?"selected":""}>System</option></select></label></section>
    <section><h3>Saving</h3><label class="setting-row"><span><strong>Automatic virtual disk saves</strong><small>Save the virtual disk without a large RAM snapshot.</small></span><input id="setting-autosave" type="checkbox" ${settings.autoSave?"checked":""}></label>
    <label class="setting-row"><span><strong>Autosave frequency</strong><small>How often to save while running.</small></span><select id="setting-interval"><option value="1" ${settings.autoSaveMinutes===1?"selected":""}>Every minute</option><option value="2" ${settings.autoSaveMinutes===2?"selected":""}>Every 2 minutes</option><option value="5" ${settings.autoSaveMinutes===5?"selected":""}>Every 5 minutes</option><option value="10" ${settings.autoSaveMinutes===10?"selected":""}>Every 10 minutes</option></select></label>
    </section>
    <section><h3>Graphics</h3><label class="setting-row"><span><strong>Display size</strong><small>Sets the canvas display area; the guest OS can still choose its own video mode.</small></span><select id="setting-display-resolution"><option value="800x600" ${settings.displayResolution==="800x600"?"selected":""}>800 × 600</option><option value="native" ${settings.displayResolution==="native"?"selected":""}>Native / fit</option></select></label>
    <label class="setting-row"><span><strong>VGA memory</strong><small>More video memory can help guests using larger display modes.</small></span><select id="setting-vram"><option value="8" ${settings.vramMb===8?"selected":""}>8 MB</option><option value="16" ${settings.vramMb===16?"selected":""}>16 MB</option><option value="32" ${settings.vramMb===32?"selected":""}>32 MB</option></select></label></section>
    <p class="modal-note">Graphics changes apply after restarting the VM. Only the virtual disk is saved; large RAM snapshots are disabled.</p>
    <div class="modal-actions"><button type="button" class="btn btn-primary" data-settings-close>Done</button></div>`;
  root.querySelector(".workspace")?.append(dialog);
  dialog.showModal();
  const update=()=>{persistSettings();startAutosaveLoop();};
  dialog.querySelector("#setting-theme")?.addEventListener("change",e=>{settings.theme=(e.target as HTMLSelectElement).value as AppSettings["theme"];update();});
  dialog.querySelector("#setting-autosave")?.addEventListener("change",e=>{settings.autoSave=(e.target as HTMLInputElement).checked;update();});
  dialog.querySelector("#setting-interval")?.addEventListener("change",e=>{settings.autoSaveMinutes=Number((e.target as HTMLSelectElement).value);update();});
  dialog.querySelector("#setting-vram")?.addEventListener("change",e=>{settings.vramMb=Number((e.target as HTMLSelectElement).value) as AppSettings["vramMb"];update();});
  dialog.querySelector("#setting-display-resolution")?.addEventListener("change",e=>{settings.displayResolution=(e.target as HTMLSelectElement).value as AppSettings["displayResolution"];update();});
  dialog.querySelectorAll("[data-settings-close]").forEach(button=>button.addEventListener("click",()=>dialog.close()));
  dialog.addEventListener("close",()=>dialog.remove(),{once:true});
}
function clearAutosaveLoop() { if (autosaveTimer !== undefined) window.clearInterval(autosaveTimer); autosaveTimer = undefined; }
function startAutosaveLoop() {
  clearAutosaveLoop();
  if (!settings.autoSave || !engine) return;
  autosaveTimer = window.setInterval(() => {
    if (!engine || paused) return;
    void engine.save().then(() => console.log("[VM] Automatic virtual disk save completed."))
      .catch(error => { console.error("[VM] Automatic save failed:", error); notify("Autosave failed. Check available browser storage.", true); });
  }, Math.max(1, settings.autoSaveMinutes) * 60_000);
}
function showSettings(returnTo: "dashboard" | "workspace" = "dashboard") {
  root.innerHTML = `
    <div class="workspace settings-page">
      <header class="topbar"><button class="brand" data-action="settings-back"><span class="brand-mark">W</span> WEB<span class="brand-muted">VM</span></button><div class="crumb">Settings</div></header>
      <main class="about-page">
        <div class="eyebrow">PERSONALIZE YOUR WORKSPACE</div><h1>Settings</h1><p class="about-lead">Choose how WEB-VM looks and how virtual machine sessions are saved. Settings are stored locally in this browser.</p>
        <section class="about-card"><h2>Appearance</h2><label class="setting-row"><span><strong>Site theme</strong><small>Choose dark, light, or follow your device.</small></span><select id="setting-theme"><option value="dark" ${settings.theme==="dark"?"selected":""}>Dark</option><option value="light" ${settings.theme==="light"?"selected":""}>Light</option><option value="system" ${settings.theme==="system"?"selected":""}>System</option></select></label></section>
        <section class="about-card"><h2>Virtual machine saving</h2>
          <label class="setting-row"><span><strong>Automatic session saves</strong><small>Save the virtual disk in the background; no RAM snapshot is created.</small></span><input id="setting-autosave" type="checkbox" ${settings.autoSave?"checked":""}></label>
          <label class="setting-row"><span><strong>Autosave frequency</strong><small>How often to save while the VM is running.</small></span><select id="setting-interval"><option value="1" ${settings.autoSaveMinutes===1?"selected":""}>Every minute</option><option value="2" ${settings.autoSaveMinutes===2?"selected":""}>Every 2 minutes</option><option value="5" ${settings.autoSaveMinutes===5?"selected":""}>Every 5 minutes</option><option value="10" ${settings.autoSaveMinutes===10?"selected":""}>Every 10 minutes</option></select></label>
          <p class="modal-note">Only the virtual disk is kept. Large session snapshots are disabled to conserve browser storage.</p>
        </section>
        <section class="about-card"><h2>Graphics</h2>
          <label class="setting-row"><span><strong>Display size</strong><small>Sets the canvas display area; the guest OS can still choose its own video mode.</small></span><select id="setting-display-resolution"><option value="800x600" ${settings.displayResolution==="800x600"?"selected":""}>800 × 600</option><option value="native" ${settings.displayResolution==="native"?"selected":""}>Native / fit</option></select></label>
          <label class="setting-row"><span><strong>VGA memory</strong><small>More video memory can help guests using larger display modes.</small></span><select id="setting-vram"><option value="8" ${settings.vramMb===8?"selected":""}>8 MB</option><option value="16" ${settings.vramMb===16?"selected":""}>16 MB</option><option value="32" ${settings.vramMb===32?"selected":""}>32 MB</option></select></label>
        </section>
        <div class="about-actions"><button class="btn btn-primary" data-action="settings-back">← Back</button><span id="settings-saved" class="settings-saved">Changes save automatically</span></div>
      </main><div id="toast" class="toast"></div>
    </div>`;
  const update = () => { persistSettings(); if (activeMachine) startAutosaveLoop(); const status=el("#settings-saved"); if(status) status.textContent="Settings saved"; };
  el("#setting-theme")?.addEventListener("change", e=>{settings.theme=(e.target as HTMLSelectElement).value as AppSettings["theme"];update();});
  el("#setting-autosave")?.addEventListener("change", e=>{settings.autoSave=(e.target as HTMLInputElement).checked;update();});
  el("#setting-interval")?.addEventListener("change", e=>{settings.autoSaveMinutes=Number((e.target as HTMLSelectElement).value);update();});
  el("#setting-vram")?.addEventListener("change", e=>{settings.vramMb=Number((e.target as HTMLSelectElement).value) as AppSettings["vramMb"];update();});
  el("#setting-display-resolution")?.addEventListener("change", e=>{settings.displayResolution=(e.target as HTMLSelectElement).value as AppSettings["displayResolution"];update();});
  root.querySelectorAll<HTMLElement>('[data-action="settings-back"]').forEach(button=>button.addEventListener("click",()=>{if(returnTo==="workspace"&&activeMachine)showWorkspace(activeMachine);else void renderDashboard();}));
}
function showAbout() {
  root.innerHTML = `
    <div class="workspace">
      <header class="topbar"><button class="brand" data-action="back"><span class="brand-mark">W</span> WEB<span class="brand-muted">VM</span></button><div class="crumb">About <span>/</span> Developer tools</div></header>
      <main class="about-page">
        <div class="eyebrow">WEB-VM · BROWSER EDITION</div>
        <h1>About & developer tools</h1>
        <p class="about-lead">WEB-VM runs compatible x86 guests in your browser using WebAssembly. The 64-bit engine is experimental. This page documents the browser-console tools for debugging and reverse engineering.</p>
        <section class="about-card">
          <h2>Quick start</h2>
          <p>Open your browser's developer console, paste a command, and press Enter. On desktop, usually press <kbd>F12</kbd> or <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>I</kbd>.</p>
          <div class="command-row"><code>await WEBVM.debug()</code><button class="btn btn-secondary" data-copy-command="await WEBVM.debug()">Copy</button></div>
          <small>Loads Eruda from jsDelivr and opens its mobile-friendly developer console. This requires an internet connection and loads a third-party script only when you request it.</small>
        </section>
        <section class="about-card">
          <h2>Console commands</h2>
          <div class="command-list">
            <div><code>WEBVM.help()</code><p>List available commands and short descriptions.</p><button class="btn btn-secondary" data-copy-command="WEBVM.help()">Copy</button></div>
            <div><code>WEBVM.diagnostics()</code><p>Print a diagnostic snapshot: browser, page, service worker, WebAssembly, emulator globals, errors and requested resources.</p><button class="btn btn-secondary" data-copy-command="WEBVM.diagnostics()">Copy</button></div>
            <div><code>await WEBVM.copyDiagnostics()</code><p>Collect and copy the diagnostic snapshot to your clipboard.</p><button class="btn btn-secondary" data-copy-command="await WEBVM.copyDiagnostics()">Copy</button></div>
            <div><code>await WEBVM.debug()</code><p>Load and start Eruda, a developer console designed for mobile browsers.</p><button class="btn btn-secondary" data-copy-command="await WEBVM.debug()">Copy</button></div>
            <div><code>WEBVM.resources()</code><p>List loaded and requested resource URLs with transfer sizes where available.</p><button class="btn btn-secondary" data-copy-command="WEBVM.resources()">Copy</button></div>
          </div>
        </section>
        <section class="about-card">
          <h2>Eruda without the helper</h2>
          <p>If the app helper is unavailable, paste this directly into the browser console:</p>
          <pre><code>const s = document.createElement('script');
s.src = 'https://cdn.jsdelivr.net/npm/eruda@3.4.3/eruda.min.js';
s.onload = () =&gt; eruda.init();
document.head.appendChild(s);</code></pre>
        </section>
        <section class="about-card">
          <h2>Privacy & safety</h2>
          <p>Diagnostics may include page URLs, browser details, file/resource URLs, error messages and service-worker state. Review the output before sharing it. It does not intentionally include ISO contents, machine names, or disk data. Eruda is fetched from a third-party CDN only after you run the command.</p>
        </section>
        <div class="about-actions"><button class="btn btn-primary" data-action="back">← Back to workspace</button></div>
      </main><div id="toast" class="toast"></div>
    </div>`;
  root.querySelectorAll<HTMLButtonElement>("[data-copy-command]").forEach(button => button.addEventListener("click", async () => {
    const command = button.dataset.copyCommand ?? "";
    try { await navigator.clipboard.writeText(command); notify("Command copied."); }
    catch { notify("Clipboard unavailable. Select and copy the command.", true); }
  }));
  root.querySelectorAll<HTMLElement>('[data-action="back"]').forEach(button => button.addEventListener("click", () => void renderDashboard()));
}

function bindDashboard() {
  root.querySelectorAll<HTMLElement>("[data-action]").forEach(node => node.addEventListener("click", () => {
    const action=node.dataset.action;
    if(action==="create") { const d=el("#create-dialog") as HTMLDialogElement; if(!listIsos) return; d.showModal(); }
    if(action==="import") el("#iso-input")?.click();
    if(action==="close-modal") (el("#create-dialog") as HTMLDialogElement).close();
    if(action==="install-app") void installPwa().catch(error=>notify(error instanceof Error?error.message:"Could not start app installation.",true));
    if(action==="about") showAbout();
    if(action==="settings") showSettings("dashboard");
  }));
  root.querySelectorAll<HTMLElement>("[data-open]").forEach(node=>node.addEventListener("click",()=>{const mId=node.dataset.open; void getMachines().then(ms=>{const m=ms.find(x=>x.id===mId);if(m)showWorkspace(m);});}));
  root.querySelectorAll<HTMLElement>("[data-remove]").forEach(node=>node.addEventListener("click",async()=>{if(confirm("Remove this ISO from your library? Existing machines referencing it will no longer be able to boot.")){await removeIso(node.dataset.remove!);await renderDashboard();}}));
  const input = el("#iso-input") as HTMLInputElement | null;
  const drop = el("#drop-zone");
  // The whole upload panel opens the file picker, not only the browse link.
  drop?.addEventListener("click", event => {
    if ((event.target as HTMLElement).closest("button")) return;
    input?.click();
  });
  drop?.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      input?.click();
    }
  });
  input?.addEventListener("change", async event => {
    const picker = event.currentTarget as HTMLInputElement;
    const file = picker.files?.[0];
    if (file) await handleImport(file);
    picker.value = "";
  });
  drop?.addEventListener("dragover", event => {
    event.preventDefault();
    drop.classList.add("dragover");
  });
  drop?.addEventListener("dragleave", () => drop.classList.remove("dragover"));
  drop?.addEventListener("drop", event => {
    event.preventDefault();
    drop.classList.remove("dragover");
    const file = (event as DragEvent).dataTransfer?.files?.[0];
    if (file) void handleImport(file);
  });
  const diskSizeSelect = el("#machine-disk-size") as HTMLSelectElement | null;
  const customDiskWrap = el("#custom-disk-size-wrap");
  diskSizeSelect?.addEventListener("change", () => { if (customDiskWrap) customDiskWrap.hidden = diskSizeSelect.value !== "custom"; });
  const architectureSelect = el("#machine-architecture") as HTMLSelectElement | null;
  architectureSelect?.addEventListener("change", () => {
    const ram = el("#machine-ram") as HTMLSelectElement | null;
    const note = el("#architecture-note");
    if (architectureSelect.value === "x86_64") {
      if (ram) ram.value = "512";
      if (note) note.textContent = "Experimental 64-bit engine. This mobile-stability profile limits guest RAM to 512 MB, which may be insufficient for many 64-bit operating systems.";
    } else if (note) {
      note.textContent = "32-bit mode supports compatible legacy operating systems. Guest RAM is limited to 512 MB to reduce mobile browser crashes; Windows 7 officially requires at least 1 GB and may not install reliably under this limit.";
    }
  });
  el("#create-form")?.addEventListener("submit",async e=>{e.preventDefault();const form=e.currentTarget as HTMLFormElement;const data=new FormData(form);const diskChoice=String(data.get("disk-size"));
    const diskSize=diskChoice==="custom"?Number(data.get("disk-size-custom")):Number(diskChoice);
    if(!Number.isInteger(diskSize)||diskSize<16||diskSize>8192){notify("Choose a virtual disk size between 16 MB and 8192 MB.",true);return;}
    const ram=Number(data.get("ram"));
    if(![256,512].includes(ram)){notify("Choose 256 MB or 512 MB guest RAM in the mobile-stability profile.",true);return;}
    const machine:MachineRecord={id:uid(),name:String(data.get("name")).trim(),isoId:String(data.get("iso")),ram,architecture:String(data.get("architecture")) as "x86" | "x86_64",createdAt:Date.now(),lastUsed:0,diskSize};await putMachine(machine);(el("#create-dialog") as HTMLDialogElement).close();showWorkspace(machine);});
}
async function handleImport(file: File) {
  const wrap=el("#upload-progress"),bar=el("#progress-bar"),value=el("#progress-value"),name=el("#progress-name");
  if(wrap)wrap.hidden=false;if(name)name.textContent=file.name;
  try { await importIso(file,p=>{if(bar)(bar as HTMLElement).style.width=p+"%";if(value)value.textContent=p+"%";});notify(file.name.toLowerCase().endsWith(".img")?"IMG disk image imported successfully.":"ISO imported successfully.");await renderDashboard(); }
  catch(e){notify(e instanceof Error?e.message:"Disk image import failed.",true);}
  finally { if(wrap)wrap.hidden=true; }
}
export function renderApp(container: HTMLElement) {
  root = container;
  setupPwaInstall();
  applyTheme();
  root.innerHTML = '<main class="startup-error"><h1>WEB-VM is starting…</h1><p>Loading your local workspace.</p></main>';
  void renderDashboard().catch(error => {
    const message = error instanceof Error ? error.message : String(error);
    root.innerHTML = '<main class="startup-error" style="min-height:100vh;display:grid;align-content:center;justify-items:center;gap:14px;padding:32px;background:#090d16;color:#e8edf7;font:14px system-ui;text-align:center"><h1 style="margin:0">WEB-VM could not start</h1><p style="max-width:680px;color:#aab7ca">' + esc(message) + '</p><button id="retry-startup" type="button" style="padding:10px 18px;border:0;border-radius:7px;background:#617df0;color:white;cursor:pointer">Try again</button></main>';
    root.querySelector("#retry-startup")?.addEventListener("click", () => renderApp(container));
  });
}
