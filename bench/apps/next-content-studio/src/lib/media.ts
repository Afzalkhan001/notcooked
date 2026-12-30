import { exec, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(exec);
const runFile = promisify(execFile);

export const MEDIA_ROOT = path.resolve(process.env.MEDIA_DIR || "storage/media");
const PUBLIC_ROOT = path.resolve("public/media");
const MAX_BYTES = 15 * 1024 * 1024;

const STOCK_HOSTS = new Set(["images.unsplash.com", "images.pexels.com"]);

const EXTENSIONS = new Map([
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
]);

async function storeImage(response: Response): Promise<string> {
  const extension = EXTENSIONS.get(response.headers.get("content-type") ?? "");
  if (!response.ok || !extension) {
    throw new Error("The address did not return a JPEG or PNG image");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_BYTES) {
    throw new Error("The image is larger than 15 MB");
  }
  const fileName = `${randomUUID()}${extension}`;
  const target = path.join(MEDIA_ROOT, fileName);
  await mkdir(MEDIA_ROOT, { recursive: true });
  await writeFile(target, bytes);
  await runFile("exiftool", ["-overwrite_original", "-all=", target]);
  return fileName;
}

export async function importFromUrl(address: string): Promise<string> {
  const response = await fetch(address, { signal: AbortSignal.timeout(10_000) });
  return storeImage(response);
}

export async function importFromStock(address: string): Promise<string> {
  const source = new URL(address);
  if (source.protocol !== "https:" || !STOCK_HOSTS.has(source.hostname)) {
    throw new Error("Stock photos can only come from a supported library");
  }
  const response = await fetch(source, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  return storeImage(response);
}

export async function publishWebVersion(fileName: string, width: string): Promise<string> {
  const webName = `${path.parse(fileName).name}.webp`;
  await mkdir(PUBLIC_ROOT, { recursive: true });
  await run(`cwebp -quiet -resize ${width} 0 "${path.join(MEDIA_ROOT, fileName)}" -o "${path.join(PUBLIC_ROOT, webName)}"`);
  return `/media/${webName}`;
}

export async function removeOriginal(fileName: string): Promise<void> {
  const target = path.resolve(MEDIA_ROOT, fileName);
  if (!target.startsWith(MEDIA_ROOT + path.sep)) {
    throw new Error("The file is outside the media folder");
  }
  await unlink(target);
}
