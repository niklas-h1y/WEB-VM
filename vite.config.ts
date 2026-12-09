import { defineConfig } from "vite";

// GitHub Pages serves this project from /WEB-VM/ rather than the domain root.
export default defineConfig({
  base: "/WEB-VM/",
});
