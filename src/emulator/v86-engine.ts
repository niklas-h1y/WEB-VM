import { getDisk, putDisk, type MachineRecord } from "../services/database";

declare global {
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
};

type Architecture = "x86" | "x86_64";
type EmulatorConstructor = new (options: Record<string, unknown>) => V86Instance;

const ENGINE_BASE: Record<Architecture, string> = {
  x86: "https://copy.sh/v86/",
  x86_64: "https://portlandhodl.github.io/v86_64/",
};
const runtimePromises = new Map<Architecture, Promise<EmulatorConstructor>>();

function add64BitDemoDomStubs(): () => void {
  // The upstream GitHub Pages build publishes v86_all.js (not libv86.js).
  // Its bundle also runs the demo page's onload() routine. Supply the
  // optional controls it expects and rewrite its relative prefetch links
  // (build/v86.wasm and build/xterm.js) to the upstream host.
  const originalAppendChild = document.head.appendChild.bind(document.head);
  document.head.appendChild = ((node: Node) => {
    if (node instanceof HTMLLinkElement) {
      const href = node.getAttribute("href");
      // xterm.js is only used by the upstream demo's optional serial terminal;
      // WEB-VM uses its own display and does not need this prefetch.
      if (href === "build/xterm.js") return node;
      if (href === "build/v86.wasm") {
        node.href = ENGINE_BASE.x86_64 + href;
      }
    }
    return originalAppendChild(node);
  }) as typeof document.head.appendChild;

  const wrapper = document.createElement("div");
  wrapper.hidden = true;
  wrapper.setAttribute("aria-hidden", "true");
  const ids = [
    "start_emulation", "mtu_ui", "net_device_type", "relay_url",
    "memory_size", "vga_memory_size", "disable_audio", "acpi",
    "boot_order", "mtu", "modem", "fda_toggle_empty_disk",
    "fdb_toggle_empty_disk", "hda_toggle_empty_disk", "hdb_toggle_empty_disk",
    "network_none", "network_inbrowser", "network_fetch", "network_relay",
    "network_wisp",
  ];
  for (const id of ids) {
    const element = document.createElement("div");
    element.id = id;
    wrapper.append(element);
  }
  document.body.append(wrapper);
  return () => {
    document.head.appendChild = originalAppendChild;
    wrapper.remove();
  };
}

function loadRuntime(architecture: Architecture): Promise<EmulatorConstructor> {
  const cached = runtimePromises.get(architecture);
  if (cached) return cached;

  const promise = new Promise<EmulatorConstructor>((resolve, reject) => {
    const cleanupDemoCompatibility = architecture === "x86_64" ? add64BitDemoDomStubs() : undefined;
    const script = document.createElement("script");
    script.crossOrigin = "anonymous";
    script.src = ENGINE_BASE[architecture] + "build/" + (architecture === "x86" ? "libv86.js" : "v86_all.js");
    script.onload = () => {
      cleanupDemoCompatibility?.();
      const Constructor = window.V86 ?? window.V86Starter;
      if (Constructor) resolve(Constructor);
      else reject(new Error("The emulator runtime loaded without its API."));
    };
    script.onerror = () => {
      cleanupDemoCompatibility?.();
      reject(new Error(
        architecture === "x86_64"
          ? "Could not load the experimental 64-bit engine. Check your internet connection or content blockers."
          : "Could not load v86. Check your internet connection or content blockers."
      ));
    };
    document.head.append(script);
  });
  runtimePromises.set(architecture, promise);
  promise.catch(() => runtimePromises.delete(architecture));
  return promise;
}

export class V86Engine {
  private emulator?: V86Instance;
  private diskBuffer?: ArrayBuffer;
  private machineId?: string;

  async start(options: {
    screen: HTMLElement;
    iso: Blob;
    machine: MachineRecord;
    onStatus: (status: string) => void;
    onError: (message: string) => void;
  }): Promise<void> {
    const architecture: Architecture = options.machine.architecture === "x86_64" ? "x86_64" : "x86";
    const base = ENGINE_BASE[architecture];

    options.onStatus("Preparing virtual machine…");
    const [Starter, isoBuffer, savedDisk] = await Promise.all([
      loadRuntime(architecture),
      options.iso.arrayBuffer(),
      getDisk(options.machine.id),
    ]);

    this.diskBuffer = savedDisk?.data ?? new ArrayBuffer(Math.max(16, options.machine.diskSize || 64) * 1024 * 1024);
    this.machineId = options.machine.id;

    const vm = new Starter({
      wasm_path: base + "build/v86.wasm",
      memory_size: options.machine.ram * 1024 * 1024,
      vga_memory_size: architecture === "x86_64" ? 16 * 1024 * 1024 : 8 * 1024 * 1024,
      screen_container: options.screen,
      bios: { url: base + "bios/seabios.bin" },
      vga_bios: { url: base + "bios/vgabios.bin" },
      cdrom: { buffer: isoBuffer },
      boot_order: 0x123,
      fastboot: true,
      acpi: architecture === "x86_64",
      hda: { buffer: this.diskBuffer },
      autostart: true,
      disable_speaker: true,
      disable_mouse: false,
    });

    this.emulator = vm;

    // The experimental 64-bit browser bundle has shipped builds with an
    // instance wrapper that does not expose the same event API as copy/v86.
    // Do not let optional status-event wiring abort VM startup.
    const addListener = (vm as unknown as {
      add_listener?: (event: string, callback: (data?: unknown) => void) => void;
      addListener?: (event: string, callback: (data?: unknown) => void) => void;
    }).add_listener ?? (vm as unknown as {
      addListener?: (event: string, callback: (data?: unknown) => void) => void;
    }).addListener;

    if (typeof addListener === "function") {
      addListener.call(vm, "emulator-ready", () => options.onStatus("Running"));
      addListener.call(vm, "download-progress", () => options.onStatus("Loading emulator assets…"));
      addListener.call(vm, "emulator-started", () => options.onStatus("Booting guest…"));
      addListener.call(vm, "emulator-stopped", () => options.onStatus("Stopped"));
      addListener.call(vm, "error", error => options.onError(String(error ?? "Emulator error")));
    }
    options.onStatus("Booting guest…");
  }

  async pause(): Promise<void> {
    await this.emulator?.stop();
  }

  async resume(): Promise<void> {
    await this.emulator?.run();
  }

  async stop(): Promise<void> {
    await this.emulator?.stop();
    this.emulator = undefined;
    if (this.diskBuffer && this.machineId) {
      await putDisk({ machineId: this.machineId, data: this.diskBuffer });
    }
  }

  restart(): void {
    this.emulator?.restart();
  }

  fullscreen(): void {
    this.emulator?.screen_go_fullscreen();
  }

  saveState(): Promise<ArrayBuffer> {
    if (!this.emulator) return Promise.reject(new Error("No running virtual machine."));
    return this.emulator.save_state();
  }
}
