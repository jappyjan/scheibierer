import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { encodePreview } from "../lib/preview-format";
import { parseGcodePreview } from "../lib/gcode-parser";
import { Limiter } from "./process";
import { jobFile, loadJobMeta } from "./jobs";
import { UnsafeInputError } from "./paths";
import { listZipEntries, readZipEntry } from "./zip";

const MAX_GCODE_BYTES = 1024 * 1024 * 1024;
export const MIN_PREVIEW_SEGMENTS = 20_000;
export const MAX_PREVIEW_SEGMENTS = 2_000_000;

// Parsing large G-code is CPU heavy; don't let many requests pile up.
const previewLimiter = new Limiter(2, 20);

async function readPlateGcode(jobId: string, plateIndex: number) {
  const meta = await loadJobMeta(jobId);
  const plate = meta.plates.find((p) => p.index === plateIndex);
  if (!plate) throw new UnsafeInputError("Plate not found");

  if (plate.source.kind === "gcode") {
    return {
      meta,
      gcode: await readFile(jobFile(jobId, plate.source.file), "utf-8"),
    };
  }
  const { entry: entryName } = plate.source;
  const archive = await readFile(jobFile(jobId, plate.source.file));
  const entry = listZipEntries(archive).find((e) => e.name === entryName);
  if (!entry) throw new UnsafeInputError("Plate not found");
  return {
    meta,
    gcode: readZipEntry(archive, entry, MAX_GCODE_BYTES).toString("utf-8"),
  };
}

export async function getPlatePreview(
  jobId: string,
  plateIndex: number,
  maxSegments: number,
): Promise<Uint8Array> {
  const budget = Math.round(
    Math.min(MAX_PREVIEW_SEGMENTS, Math.max(MIN_PREVIEW_SEGMENTS, maxSegments)),
  );
  // Round the budget so the cache isn't trivially bypassed.
  const bucket = Math.ceil(budget / 50_000) * 50_000;
  const cacheFile = jobFile(jobId, `preview_${plateIndex}_${bucket}.bin`);
  if (existsSync(cacheFile)) {
    await loadJobMeta(jobId); // enforces expiry
    return new Uint8Array(await readFile(cacheFile));
  }

  return previewLimiter.run(async () => {
    const { meta, gcode } = await readPlateGcode(jobId, plateIndex);
    const preview = parseGcodePreview(gcode, {
      maxSegments: bucket,
      bed: meta.bed,
    });
    const encoded = encodePreview(preview);
    await writeFile(cacheFile, encoded);
    return encoded;
  });
}
