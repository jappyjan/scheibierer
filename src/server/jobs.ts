import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { Console } from "../utils/console";
import { JOB_TTL_MINUTES } from "../utils/config";
import { JOBS_DIR, UnsafeInputError, resolveInside } from "./paths";

export interface JobPlate {
  index: number;
  label: string;
  /** File inside the job directory holding the plate's G-code, or the 3MF. */
  source:
    | { kind: "gcode"; file: string }
    | { kind: "3mf"; file: string; entry: string };
}

export interface JobMeta {
  id: string;
  createdAt: number;
  printer: { manufacturer: string; model: string; name: string };
  /** Sanitized base name used for files on the printer. */
  baseName: string;
  output: { kind: "3mf"; file: string } | { kind: "gcode"; files: string[] };
  plates: JobPlate[];
  bed?: Array<[number, number]>;
}

const JOB_ID_PATTERN = /^[a-f0-9]{32}$/;
const META_FILE = "meta.json";

export function jobTtlMs() {
  return JOB_TTL_MINUTES * 60 * 1000;
}

export function assertJobId(jobId: unknown): string {
  if (typeof jobId !== "string" || !JOB_ID_PATTERN.test(jobId)) {
    throw new UnsafeInputError("Invalid job id");
  }
  return jobId;
}

export function jobDirectory(jobId: string) {
  return resolveInside(JOBS_DIR, assertJobId(jobId));
}

export function jobFile(jobId: string, ...parts: string[]) {
  return resolveInside(jobDirectory(jobId), ...parts);
}

export async function createJobDirectory(): Promise<{
  id: string;
  dir: string;
}> {
  await mkdir(JOBS_DIR, { recursive: true, mode: 0o700 });
  const id = randomBytes(16).toString("hex");
  const dir = jobDirectory(id);
  await mkdir(dir, { mode: 0o700 });
  return { id, dir };
}

export async function saveJobMeta(meta: JobMeta) {
  await writeFile(jobFile(meta.id, META_FILE), JSON.stringify(meta), {
    mode: 0o600,
  });
}

export async function loadJobMeta(jobId: string): Promise<JobMeta> {
  const metaFile = jobFile(jobId, META_FILE);
  if (!existsSync(metaFile)) {
    throw new UnsafeInputError(
      "This slicing result has expired. Please slice again.",
    );
  }
  const meta = JSON.parse(await readFile(metaFile, "utf-8")) as JobMeta;
  if (Date.now() - meta.createdAt > jobTtlMs()) {
    await deleteJob(jobId);
    throw new UnsafeInputError(
      "This slicing result has expired. Please slice again.",
    );
  }
  return meta;
}

export async function deleteJob(jobId: string) {
  await rm(jobDirectory(jobId), { recursive: true, force: true });
}

export async function cleanupExpiredJobs() {
  if (!existsSync(JOBS_DIR)) return;
  const now = Date.now();
  for (const name of await readdir(JOBS_DIR)) {
    try {
      const dir = resolveInside(JOBS_DIR, name);
      const info = await stat(dir);
      if (now - info.mtimeMs > jobTtlMs()) {
        Console.debug("Removing expired job", name);
        await rm(dir, { recursive: true, force: true });
      }
    } catch (error) {
      Console.warn("Failed to clean up job", name, error);
    }
  }
}

declare global {
  var __fablabJobCleanupTimer: NodeJS.Timeout | undefined;
}

export function ensureCleanupTimer() {
  if (globalThis.__fablabJobCleanupTimer) return;
  const timer = setInterval(
    () => {
      cleanupExpiredJobs().catch((error) =>
        Console.error("Job cleanup failed", error),
      );
    },
    5 * 60 * 1000,
  );
  timer.unref();
  globalThis.__fablabJobCleanupTimer = timer;
}
