# WEB-VM

A browser-based virtual PC emulator with 32-bit and experimental 64-bit x86 modes.

## Mobile app, PWA, and APK

- **On-screen keyboard:** open a VM and tap “Show keyboard” below the guest display. It provides letters, numbers, function keys, modifiers, navigation, and Enter/Backspace for touch devices.
- **Installable PWA:** visit the HTTPS site in a supported browser and use “Install app” (or the browser menu). On iPhone/iPad, use Safari Share → Add to Home Screen. The service worker caches the app shell and same-origin assets; emulator firmware/runtime downloads still need an internet connection.
- **Android APK:** every push to `main` triggers the “Build Android APK” workflow. Open the repository’s Actions tab, select the latest successful run, and download the `web-vm-android-debug-apk` artifact. It is a debug APK for testing/sideloading, not a Play Store-signed release. The native project is generated in CI with Capacitor.

To build locally, install Android Studio and the Android SDK, then run `npm install`, `npm run build`, `npx cap add android`, `npx cap sync android`, and build the Android project with Gradle or Android Studio.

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

Startup resources (the emulator runtime, ISO buffer, and saved virtual disk) are prepared concurrently. Fast boot is enabled to skip the BIOS boot menu. Guest RAM is limited to 256 or 512 MB in the mobile-stability profile, and VGA memory is 8 MB. ACPI is enabled for newer guest operating systems. Performance depends heavily on the host device and browser.

## Storage and compatibility

ISO files and virtual disks are stored locally in IndexedDB and are not uploaded to a server. Virtual disk size is configurable when creating a VM. Important limitation: the current v86 integration still loads the complete writable disk into an ArrayBuffer while the VM runs. OPFS-backed, on-demand writable disk I/O is not implemented yet; large disks can therefore consume substantial RAM and may crash mobile browsers. Guest networking, configurable CPU count, and save/restore snapshots are not yet implemented.

Old machines created before the architecture selector continue to use 32-bit x86 by default. Guest RAM is limited to 256 or 512 MB by the mobile-stability profile. This is suitable for lightweight legacy guests but is below Windows 7’s published 1 GB minimum for 32-bit installations; Windows 7 cannot be promised to install or run reliably until a higher-memory profile and disk I/O improvements are available. The experimental 64-bit engine may also require more RAM than this profile allows.

## Project structure

- `src/services/database.ts`: IndexedDB persistence for machines, ISO metadata, and disk data.
- `src/services/iso-manager.ts`: ISO import, validation, progress, and removal.
- `src/emulator/v86-engine.ts`: runtime selection and emulator lifecycle adapter.
- `src/ui/app.ts`: dashboard, machine workspace, and UI event wiring.
- `src/style.css`: responsive dark interface.

## Privacy

ISO files and virtual disks stay in the current browser profile. Clearing site data removes them. Emulator runtimes and firmware are fetched from upstream distributions at runtime.
