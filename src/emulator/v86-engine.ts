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

const BASE = "https://copy.sh/v86/";
let runtime: Promise<void> | undefined;

function loadRuntime(): Promise<void> {
  if (window.V86 || window.V86Starter) return Promise.resolve();
  if (!runtime) {
    runtime = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = BASE + "build/libv86.js";
      script.onload = () => {
        if (window.V86 || window.V86Starter) resolve();
        else reject(new Error("v86 runtime loaded without its API."));
      };
      script.onerror = () => reject(new Error("Could not load v86. Check your internet connection or content blockers."));
      document.head.append(script);
    });
  }
  return runtime;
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
    await loadRuntime();
    const isoBuffer = await options.iso.arrayBuffer();
    const Starter = window.V86 ?? window.V86Starter;
    if (!Starter) throw new Error("v86 API unavailable.");

    const savedDisk = await getDisk(options.machine.id);
    this.diskBuffer = savedDisk?.data ?? new ArrayBuffer(Math.max(16, options.machine.diskSize || 64) * 1024 * 1024);
    this.machineId = options.machine.id;

    const vm = new Starter({
      wasm_path: BASE + "build/v86.wasm",
      memory_size: options.machine.ram * 1024 * 1024,
      vga_memory_size: 8 * 1024 * 1024,
      screen_container: options.screen,
      bios: { url: BASE + "bios/seabios.bin" },
      vga_bios: { url: BASE + "bios/vgabios.bin" },
      cdrom: { buffer: isoBuffer },
      // Explicitly try the attached installer CD before the empty virtual hard disk.
      // v86 AUTO boot order can prefer the hard disk on some BIOS configurations.
      boot_order: 0x123,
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
