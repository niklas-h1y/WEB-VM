import { defineConfig } from "vite";

// Relative asset URLs work both under GitHub Pages (/WEB-VM/) and inside
// Capacitor's local WebView (https://localhost/).
export default defineConfig({ base: "./" });
