import { getDisk, putDisk, type MachineRecord } from "../services/database";

declare global {
  interface ImportMeta {
    readonly env: { readonly BASE_URL: string };
  }
  interface Window {
    V86?: new (options: Record<string, unknown>) => V86Instance;
    V86Starter?: new (options: Record<string, unknown>) => V86Instance;
  }
}

export type V86Instance = {
  add_listener(event: string, callback: (data?: unknown) => void): void;
  stop(): Promise<void>;
  run(): Promise<void>;
  restart(): void;
  screen_go_fullscreen(): void;
  save_state(): Promise<ArrayBuffer>;
  restore_state(state: ArrayBuffer): Promise<void>;
};

type Architecture = "x86" | "x86_64";
type EmulatorConstructor = new (options: Record<string, unknown>) => V86Instance;

const ENGINE_BASE: Record<Architecture, string> = {
  x86: "https://copy.sh/v86/",
  x86_64: "https://portlandhodl.github.io/v86_64/",
};
const runtimePromises = new Map<Architecture, Promise<EmulatorConstructor>>();

function install64BitAssetUrlFix(): () => void {
  const wasmUrl = new URL("build/v86.wasm", ENGINE_BASE.x86_64).href;
  const fallbackUrl = new URL("build/v86-fallback.wasm", ENGINE_BASE.x86_64).href;
  const originalFetch = window.fetch.bind(window);
  const originalXhrOpen = XMLHttpRequest.prototype.open;

  const rewrite = (input: string | URL): string | URL => {
    const raw = String(input);
    if (raw === "build/v86.wasm" || raw.endsWith("/build/v86.wasm")) return wasmUrl;
    if (raw === "build/v86-fallback.wasm" || raw.endsWith("/build/v86-fallback.wasm")) return fallbackUrl;
    return input;
  };

  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const originalUrl = input instanceof Request ? input.url : String(input);
    const rewritten = rewrite(originalUrl);
    const response = await originalFetch(rewritten, init);
    if (originalUrl.includes("v86.wasm") || String(rewritten).includes("v86.wasm")) {
      console.log("[VM] 64-bit WASM response:", {
        requested: originalUrl,
        fetched: String(rewritten),
        status: response.status,
        ok: response.ok,
        contentType: response.headers.get("content-type"),
        contentLength: response.headers.get("content-length"),
      });
    }
    return response;
  }) as typeof window.fetch;

  XMLHttpRequest.prototype.open = function(
    method: string,
    url: string | URL,
    async?: boolean,
    username?: string | null,
    password?: string | null,
  ): void {
    const rewritten = rewrite(url);
    originalXhrOpen.call(this, method, rewritten, async ?? true, username ?? null, password ?? null);
  };

  console.log("[VM] 64-bit WebAssembly URL:", wasmUrl);
  return () => {
    window.fetch = originalFetch;
    XMLHttpRequest.prototype.open = originalXhrOpen;
  };
}

function loadRuntime(architecture: Architecture): Promise<EmulatorConstructor> {
  const cached = runtimePromises.get(architecture);
  if (cached) return cached;

  const promise = new Promise<EmulatorConstructor>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = architecture === "x86"
      ? `${import.meta.env.BASE_URL}runtime/libv86.js`
      : "https://github.com/portlandhodl/v86_64/releases/download/latest/libv86.js";
    script.onload = () => {
      const Constructor = window.V86 ?? window.V86Starter;
      if (Constructor) resolve(Constructor);
      else reject(new Error("The emulator runtime loaded without its API."));
    };
    script.onerror = () => {
      reject(new Error(architecture === "x86_64"
        ? "Could not load the experimental 64-bit engine. Check your internet connection or content blockers."
        : "Could not load v86. Check your internet connection or content blockers."));
    };
    document.head.append(script);
  });
  runtimePromises.set(architecture, promise);
  promise.catch(() => runtimePromises.delete(architecture));
  return promise;
}

const SET1_SCANCODES: Record<string, number[]> = {
  Escape:[0x01], Digit1:[0x02], Digit2:[0x03], Digit3:[0x04], Digit4:[0x05],
  Digit5:[0x06], Digit6:[0x07], Digit7:[0x08], Digit8:[0x09], Digit9:[0x0a],
  Digit0:[0x0b], Minus:[0x0c], Equal:[0x0d], Backspace:[0x0e], Tab:[0x0f],
  KeyQ:[0x10], KeyW:[0x11], KeyE:[0x12], KeyR:[0x13], KeyT:[0x14], KeyY:[0x15],
  KeyU:[0x16], KeyI:[0x17], KeyO:[0x18], KeyP:[0x19], BracketLeft:[0x1a],
  BracketRight:[0x1b], Enter:[0x1c], ControlLeft:[0x1d], KeyA:[0x1e],
  KeyS:[0x1f], KeyD:[0x20], KeyF:[0x21], KeyG:[0x22], KeyH:[0x23], KeyJ:[0x24],
  KeyK:[0x25], KeyL:[0x26], Semicolon:[0x27], Quote:[0x28], Backquote:[0x29],
  ShiftLeft:[0x2a], Backslash:[0x2b], KeyZ:[0x2c], KeyX:[0x2d], KeyC:[0x2e],
  KeyV:[0x2f], KeyB:[0x30], KeyN:[0x31], KeyM:[0x32], Comma:[0x33],
  Period:[0x34], Slash:[0x35], ShiftRight:[0x36], AltLeft:[0x38], Space:[0x39],
  CapsLock:[0x3a], F1:[0x3b], F2:[0x3c], F3:[0x3d], F4:[0x3e], F5:[0x3f],
  F6:[0x40], F7:[0x41], F8:[0x42], F9:[0x43], F10:[0x44], F11:[0x57], F12:[0x58],
  ArrowUp:[0xe0,0x48], ArrowLeft:[0xe0,0x4b], ArrowRight:[0xe0,0x4d],
  ArrowDown:[0xe0,0x50], Delete:[0xe0,0x53],
};

export class V86Engine {
  private emulator?: V86Instance;
  private diskBuffer?: ArrayBuffer;
  private machineId?: string;
  private cleanupAssetUrlFix?: () => void;

  async start(options: {
    screen: HTMLElement;
    iso: Blob;
    isoName: string;
    vgaMemoryMb: number;
    machine: MachineRecord;
    onStatus: (status: string) => void;
    onError: (message: string) => void;
  }): Promise<void> {
    const architecture: Architecture = options.machine.architecture === "x86_64" ? "x86_64" : "x86";
    const base = ENGINE_BASE[architecture];

    options.onStatus("Preparing virtual machine…");
    // v86's AsyncFileBuffer reads the ISO in small slices on demand. Wrapping the
    // stored Blob as a File avoids allocating an ArrayBuffer the size of the ISO.
    const isDiskImage = options.isoName.toLowerCase().endsWith(".img");
    const isoFile = isDiskImage ? undefined : new File([options.iso], options.isoName || "boot.iso", { type: "application/octet-stream" });
    const [Starter, savedDisk] = await Promise.all([loadRuntime(architecture), getDisk(options.machine.id)]);
    // The first IMG boot seeds the writable hard disk from the imported raw image.
    // Later starts use the saved disk buffer so guest changes persist.
    this.diskBuffer = savedDisk?.data ?? (isDiskImage ? await options.iso.arrayBuffer() : new ArrayBuffer(Math.max(1, options.machine.diskSize || 64) * 1024 * 1024));

    this.machineId = options.machine.id;

    if (architecture === "x86_64") {
      this.cleanupAssetUrlFix?.();
      this.cleanupAssetUrlFix = install64BitAssetUrlFix();
    }

    const wasmUrl = architecture === "x86"
      ? `${import.meta.env.BASE_URL}runtime/v86.wasm`
      : new URL("build/v86.wasm", base).href;
    console.log("[VM] Starting", architecture, "engine; WASM:", wasmUrl);
    const vm = new Starter({
      wasm_path: wasmUrl,
      // Keep guest RAM within the mobile-safe profile. v86 expects power-of-two memory sizes.
      memory_size: options.machine.ram >= 512 ? 512 * 1024 * 1024 : 256 * 1024 * 1024,
      vga_memory_size: Math.max(8, Math.min(32, options.vgaMemoryMb || 16)) * 1024 * 1024,
      screen_container: options.screen,
      bios: { url: architecture === "x86"
        ? `${import.meta.env.BASE_URL}runtime/bios/seabios.bin`
        : new URL("bios/seabios.bin", base).href },
      vga_bios: { url: architecture === "x86"
        ? `${import.meta.env.BASE_URL}runtime/bios/vgabios.bin`
        : new URL("bios/vgabios.bin", base).href },
      ...(isoFile ? { cdrom: { buffer: isoFile, async: true } } : {}),
      // 0x132 boots the hard disk before CD/floppy; ISO installs remain CD-first.
      boot_order: isDiskImage ? 0x132 : 0x123,
      fastboot: true,
      // ACPI is needed by many newer guest operating systems, including Windows 7.
      acpi: true,
      hda: { buffer: this.diskBuffer },
      autostart: true,
      disable_speaker: true,
      disable_mouse: false,
    });

    this.emulator = vm;
    (window as Window & { __WEBVM_EMULATOR__?: unknown }).__WEBVM_EMULATOR__ = vm;
    const instance = vm as unknown as Record<string, unknown>;
    console.log("[VM] Emulator instance created; API:", {
      constructor: (vm as unknown as { constructor?: { name?: string } }).constructor?.name,
      ownKeys: Object.keys(instance),
      prototypeKeys: Object.getOwnPropertyNames(Object.getPrototypeOf(vm) ?? {}),
      add_listener: typeof instance.add_listener,
      addListener: typeof instance.addListener,
      stop: typeof instance.stop,
      run: typeof instance.run,
      restart: typeof instance.restart,
    });

    const addListener = (vm as unknown as {
      add_listener?: (event: string, callback: (data?: unknown) => void) => void;
      addListener?: (event: string, callback: (data?: unknown) => void) => void;
    }).add_listener ?? (vm as unknown as {
      addListener?: (event: string, callback: (data?: unknown) => void) => void;
    }).addListener;

    if (typeof addListener === "function") {
      addListener.call(vm, "emulator-ready", () => {
        options.onStatus("Running");
      });
      addListener.call(vm, "download-progress", () => options.onStatus("Loading emulator assets…"));
      addListener.call(vm, "emulator-started", () => options.onStatus("Booting guest…"));
      addListener.call(vm, "emulator-stopped", () => options.onStatus("Stopped"));
      addListener.call(vm, "error", error => options.onError(String(error ?? "Emulator error")));
    }
    options.onStatus("Booting guest…");
  }

  sendText(text: string): boolean {
    const vm = this.emulator as unknown as {
      keyboard_send_text?: (value: string) => void;
    } | undefined;
    if (!vm?.keyboard_send_text) return false;
    vm.keyboard_send_text(text);
    return true;
  }

  sendKey(key: string, down: boolean): boolean {
    const vm = this.emulator as unknown as {
      keyboard_send_scancodes?: (codes: number[]) => void;
    } | undefined;
    if (!vm) return false;
    const code = SET1_SCANCODES[key];
    if (code && vm.keyboard_send_scancodes) {
      vm.keyboard_send_scancodes(down ? code : code.map((value, index) =>
        index === code.length - 1 ? value | 0x80 : value));
      return true;
    }
    return false;
  }

  async pause(): Promise<void> { await this.emulator?.stop(); }
  async resume(): Promise<void> { await this.emulator?.run(); }

  async stop(): Promise<void> {
    await this.emulator?.stop();
    this.emulator = undefined;
    this.cleanupAssetUrlFix?.();
    this.cleanupAssetUrlFix = undefined;
    if (this.diskBuffer && this.machineId) {
      await putDisk({ machineId: this.machineId, data: this.diskBuffer });
    }
  }

  restart(): void { this.emulator?.restart(); }
  fullscreen(): void { this.emulator?.screen_go_fullscreen(); }
  saveState(): Promise<ArrayBuffer> {
    if (!this.emulator) return Promise.reject(new Error("No running virtual machine."));
    return this.emulator.save_state();
  }

  async save(): Promise<void> {
    if (!this.emulator || !this.machineId) throw new Error("No running virtual machine to save.");
    if (this.diskBuffer) await putDisk({ machineId: this.machineId, data: this.diskBuffer });
  }
}
