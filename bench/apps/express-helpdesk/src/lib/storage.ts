import { exec, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { config } from "../config.js";

const run = promisify(exec);
const runFile = promisify(execFile);

const EXTENSIONS = new Map([
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["application/pdf", ".pdf"],
  ["text/plain", ".txt"],
]);

export function resolveInside(baseDir: string, name: string): string | null {
  const fullPath = path.resolve(baseDir, name);
  return fullPath.startsWith(baseDir + path.sep) ? fullPath : null;
}

export async function saveUpload(ticketId: number, contents: Buffer, mimeType: string): Promise<string | null> {
  const extension = EXTENSIONS.get(mimeType);
  if (!extension) {
    return null;
  }
  const folder = path.join(config.uploadDir, String(ticketId));
  const storedName = `${randomUUID()}${extension}`;
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, storedName), contents);
  return storedName;
}

export async function detectMimeType(ticketId: number, storedName: string): Promise<string> {
  const filePath = path.join(config.uploadDir, String(ticketId), storedName);
  const { stdout } = await runFile("file", ["--brief", "--mime-type", filePath]);
  return stdout.trim();
}

export async function createThumbnail(ticketId: number, storedName: string, size: string): Promise<string> {
  const source = path.join(config.uploadDir, String(ticketId), storedName);
  const target = `${source}.thumb.png`;
  await run(`convert "${source}" -thumbnail ${size} "${target}"`);
  return target;
}
