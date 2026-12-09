# WEB-VM

A browser-based virtual PC emulator with 32-bit and experimental 64-bit x86 modes.

## Development

```bash
npm install
npm run dev
```

Build with `npm run build`; preview with `npm run preview`.

## Emulation engines

- **32-bit x86:** uses [v86](https://github.com/copy/v86), suitable for compatible legacy operating systems, DOS, and 32-bit Linux.
- **64-bit x86-64 (experimental):** uses the [v86_64 fork](https://github.com/portlandhodl/v86_64), which adds long-mode CPU support and has demonstrated boots of selected Debian and Ubuntu Linux images. Compatibility is still evolving; this is not a guarantee that every 64-bit OS or Windows image will boot.

Both engines run in WebAssembly in the browser. The 64-bit engine is loaded from its upstream GitHub Pages distribution. An internet connection is required to initialize either emulator.

## Startup and performance

Startup resources (the emulator runtime, ISO buffer, and saved virtual disk) are prepared concurrently. Fast boot is enabled to skip the BIOS boot menu. The ISO is still read into browser memory because the current local-ISO integration passes it to the emulator as an in-memory buffer; very large images can exceed available browser memory. Performance depends heavily on the host device and browser.

## Storage and compatibility

ISO files and virtual disks are stored locally in IndexedDB and are not uploaded to a server. Each VM currently has a fixed 64 MB writable disk, saved when the VM is stopped. Guest networking, configurable CPU count, and save/restore snapshots are not yet implemented.

Old machines created before the architecture selector continue to use 32-bit x86 by default. Memory is configured in MB; 64-bit guests should generally be given at least 1 GB RAM, subject to browser/device limits.

## Project structure

- `src/services/database.ts`: IndexedDB persistence for machines, ISO metadata, and disk data.
- `src/services/iso-manager.ts`: ISO import, validation, progress, and removal.
- `src/emulator/v86-engine.ts`: runtime selection and emulator lifecycle adapter.
- `src/ui/app.ts`: dashboard, machine workspace, and UI event wiring.
- `src/style.css`: responsive dark interface.

## Privacy

ISO files and virtual disks stay in the current browser profile. Clearing site data removes them. Emulator runtimes and firmware are fetched from upstream distributions at runtime.
