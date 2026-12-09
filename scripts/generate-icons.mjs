import sharp from "sharp";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const svg = await readFile(resolve(root, "public/icons/icon.svg"));
for (const size of [192, 512]) {
  await sharp(svg).resize(size, size).png().toFile(resolve(root, `public/icons/icon-${size}.png`));
}
