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

function loadRuntime(architecture: Architecture): Promise<EmulatorConstructor> {
  const cached = runtimePromises.get(architecture);
  if (cached) return cached;

  const promise = new Promise<EmulatorConstructor>((resolve, reject) => {
    const script = document.createElement("script");
    script.crossOrigin = "anonymous";
    // v86_all.js is the upstream demo bundle: it also runs the demo page's
    // UI setup and crashes when WEB-VM doesn't contain the demo's DOM.
    // libv86.js is the embeddable runtime and only exposes the V86 API.
    script.src = ENGINE_BASE[architecture] + "build/" + (architecture === "x86" ? "libv86.js" : "libv86.js");
    script.onload = () => {
      const Constructor = window.V86 ?? window.V86Starter;
      if (Constructor) resolve(Constructor);
      else reject(new Error("The emulator runtime loaded without its API."));
    };
    script.onerror = () => reject(new Error(
      architecture === "x86_64"
        ? "Could not load the experimental 64-bit engine. Check your internet connection or content blockers."
        : "Could not load v86. Check your internet connection or content blockers."
    ));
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
    vm.add_listener("emulator-ready", () => options.onStatus("Running"));
    vm.add_listener("download-progress", () => options.onStatus("Loading emulator assets…"));
    vm.add_listener("emulator-started", () => options.onStatus("Booting guest…"));
    vm.add_listener("emulator-stopped", () => options.onStatus("Stopped"));
    vm.add_listener("error", error => options.onError(String(error ?? "Emulator error")));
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
