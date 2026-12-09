# WEB-VM

A browser-based x86 PC emulator powered by [v86](https://github.com/copy/v86) and WebAssembly.

## Development

```bash
npm install
npm run dev
```

Build with `npm run build`; preview with `npm run preview`.

## Runtime

The app loads the v86 browser runtime and its BIOS/WebAssembly assets from the upstream copy.sh distribution. An internet connection is required to initialize the emulator. User ISO files and virtual disks are stored locally in IndexedDB and are not uploaded to a server.

## Compatibility

v86 emulates a 32-bit x86 PC. It is suitable for compatible legacy operating systems, FreeDOS, and selected 32-bit Linux systems. It is not an x86-64 CPU emulator: modern 64-bit Linux distributions and Windows 10/11 are not supported. Guest networking is not currently configured by this application.

ISO booting depends on the guest image being compatible with the emulated BIOS and devices. Browser memory, IndexedDB quotas, and performance vary by device. Large ISO files are kept in IndexedDB and passed to the emulator as browser buffers when starting a VM, so starting a VM requires sufficient available memory.

## Architecture

- `src/services/database.ts`: IndexedDB persistence for machines, ISO metadata, and disk data.
- `src/services/iso-manager.ts`: ISO import, validation, progress, and removal.
- `src/emulator/v86-engine.ts`: isolated v86 lifecycle adapter.
- `src/ui/app.ts`: dashboard, machine workspace, and UI event wiring.
- `src/style.css`: responsive dark interface.

## Current implementation scope

The current application provides ISO import/removal, IndexedDB metadata/blob storage, VM creation/deletion, RAM selection, v86 runtime loading, CD-ROM attachment, VGA display surface, keyboard/mouse input through v86, and start/stop/restart/pause/resume/fullscreen controls. It provides a fixed 64 MB writable virtual hard disk per VM, backed by an IndexedDB ArrayBuffer and flushed when the VM is stopped. It does **not** yet provide configurable CPU count, boot-order settings, guest networking, or save/restore snapshots. These features are intentionally not represented as working controls.

ISO import validates the .iso extension and non-empty file size, then stores the selected browser File as a Blob in IndexedDB rather than converting it to base64. Starting a VM currently reads the ISO into an ArrayBuffer because the v86 CD-ROM buffer interface requires an in-memory buffer; very large images can therefore exceed browser memory even when IndexedDB has sufficient quota.

## Privacy

ISO files and virtual disks stay in the current browser profile. Clearing site data removes them. The v86 runtime and firmware are fetched from the upstream distribution at runtime.
