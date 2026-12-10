export type AVAILABLE_LOG_LEVELS = "debug" | "info" | "warn" | "error";

function intFromEnv(name: string, fallback: number, min: number, max: number) {
  const raw = process.env[name];
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

const rawLogLevel = process.env.LOG_LEVEL;
export const LOG_LEVEL: AVAILABLE_LOG_LEVELS =
  rawLogLevel === "debug" ||
  rawLogLevel === "info" ||
  rawLogLevel === "warn" ||
  rawLogLevel === "error"
    ? rawLogLevel
    : "info";

export const SLICER_EXECUTABLE_PATH = process.env.SLICER_EXECUTABLE_PATH;

/** Maximum size of a single uploaded model file, in MB. */
export const MAX_FILE_SIZE_MB = intFromEnv("MAX_FILE_SIZE_MB", 100, 1, 2048);
/** Maximum number of different model files per job. */
export const MAX_FILES = intFromEnv("MAX_FILES", 20, 1, 200);
/** Maximum number of object instances (files x quantity) per job. */
export const MAX_TOTAL_INSTANCES = intFromEnv(
  "MAX_TOTAL_INSTANCES",
  50,
  1,
  500,
);
/** How long the slicer may run before it gets killed. */
export const SLICE_TIMEOUT_SECONDS = intFromEnv(
  "SLICE_TIMEOUT_SECONDS",
  600,
  10,
  7200,
);
/** How many slicer processes may run at the same time. */
export const MAX_CONCURRENT_SLICES = intFromEnv(
  "MAX_CONCURRENT_SLICES",
  2,
  1,
  32,
);
/** How many slice requests may wait for a free slicer slot. */
export const MAX_QUEUED_SLICES = intFromEnv("MAX_QUEUED_SLICES", 10, 0, 1000);
/** How long sliced jobs are kept for preview before they get deleted. */
export const JOB_TTL_MINUTES = intFromEnv("JOB_TTL_MINUTES", 60, 1, 24 * 60);
/**
 * Maximum size of a whole slice request (all files together), in MB.
 * Read at runtime, so it can be changed without rebuilding the image.
 */
export const MAX_REQUEST_BODY_MB = intFromEnv(
  "MAX_REQUEST_BODY_MB",
  300,
  1,
  8192,
);
/**
 * Extra origins (e.g. "https://slicer.example.org") that may send requests,
 * for setups where a reverse proxy does not forward the original Host header.
 */
export const ALLOWED_ORIGINS: readonly string[] = (
  process.env.ALLOWED_ORIGINS ?? ""
)
  .split(",")
  .map((origin) => origin.trim().replace(/\/+$/, "").toLowerCase())
  .filter(Boolean);
