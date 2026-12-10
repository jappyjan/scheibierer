import { resolve, sep } from "node:path";

export const APP_ROOT = process.cwd();
export const SLICER_CONFIGS_DIR = resolve(APP_ROOT, "slicer-configs");
export const ORIGINAL_CONFIGS_DIR = resolve(APP_ROOT, "original-bbl-configs");
/** OrcaSlicer's generic "Custom" vendor presets (MyKlipper, My Generic PLA, …). */
export const ORCA_CUSTOM_CONFIGS_DIR = resolve(
  APP_ROOT,
  "base-configs",
  "orca-custom",
);
/** Directories that `inherits` references are resolved against, in order. */
export const BASE_CONFIG_DIRS: readonly string[] = [
  ORIGINAL_CONFIGS_DIR,
  ORCA_CUSTOM_CONFIGS_DIR,
];
export const TMP_DIR = resolve(APP_ROOT, "tmp");
export const JOBS_DIR = resolve(TMP_DIR, "jobs");

export class UnsafeInputError extends Error {}

/**
 * Validates a single path segment (directory or file name) coming from
 * untrusted input. Rejects separators, traversal and control characters.
 */
export function assertSafeSegment(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 200 ||
    value === "." ||
    value === ".." ||
    /[/\\]/.test(value) ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new UnsafeInputError(`Invalid ${label}`);
  }
  return value;
}

/**
 * Resolves `parts` relative to `base` and guarantees the result stays inside
 * `base`. Throws otherwise.
 */
export function resolveInside(base: string, ...parts: string[]): string {
  const root = resolve(base);
  const target = resolve(root, ...parts);
  if (target !== root && !target.startsWith(root + sep)) {
    throw new UnsafeInputError("Path escapes its base directory");
  }
  return target;
}

/** Makes a string safe to use as (part of) a file name on a printer. */
export function sanitizeFileName(name: string, maxLength = 60): string {
  const cleaned = name
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._-]+/, "")
    .slice(0, maxLength)
    .replace(/[._-]+$/, "");
  return cleaned || "model";
}

/** Removes absolute server paths from text shown to users. */
export function redactPaths(text: string): string {
  return text.split(APP_ROOT).join("");
}
