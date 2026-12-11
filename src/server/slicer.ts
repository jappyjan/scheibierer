import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { extname } from "node:path";
import type { PrintSettings } from "../types/printer";
import { Console } from "../utils/console";
import {
  MAX_CONCURRENT_SLICES,
  MAX_QUEUED_SLICES,
  MAX_TOTAL_INSTANCES,
  SLICE_TIMEOUT_SECONDS,
  SLICER_EXECUTABLE_PATH,
} from "../utils/config";
import type { JobMeta, JobPlate } from "./jobs";
import {
  cleanupExpiredJobs,
  createJobDirectory,
  deleteJob,
  ensureCleanupTimer,
  saveJobMeta,
} from "./jobs";
import {
  BASE_CONFIG_DIRS,
  UnsafeInputError,
  assertSafeSegment,
  redactPaths,
  resolveInside,
  sanitizeFileName,
} from "./paths";
import {
  assertNozzleSize,
  findPrinter,
  machineConfigPath,
  resolveProfilePath,
} from "./printer-definitions";
import { Limiter, runProcess } from "./process";
import { extract3mfMeshes } from "./threemf";
import { listZipEntries, readZipEntry } from "./zip";

export type ModelExtension = ".stl" | ".3mf";

export interface ModelInput {
  name: string;
  data: Uint8Array;
  quantity: number;
}

export class SlicingError extends Error {}

const MAX_INHERITANCE_DEPTH = 20;
const MAX_3MF_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024;

const limiter = new Limiter(MAX_CONCURRENT_SLICES, MAX_QUEUED_SLICES);

// https://github.com/SoftFever/OrcaSlicer/wiki/Command-Line-Usage
export function getSupportedModelExtension(
  fileName: string,
): ModelExtension | null {
  const extension = extname(fileName).toLowerCase();
  return extension === ".stl" || extension === ".3mf" ? extension : null;
}

/** Cheap sanity checks so we do not feed arbitrary data to the slicer. */
export function validateModelData(extension: ModelExtension, data: Uint8Array) {
  if (data.byteLength === 0) throw new UnsafeInputError("File is empty");
  if (extension === ".3mf") {
    const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    let entries;
    try {
      entries = listZipEntries(buffer);
    } catch {
      throw new UnsafeInputError("The .3mf file is not a valid 3MF/ZIP file");
    }
    const total = entries.reduce(
      (sum, entry) => sum + entry.uncompressedSize,
      0,
    );
    if (total > MAX_3MF_UNCOMPRESSED_BYTES) {
      throw new UnsafeInputError("The .3mf file is too large when unpacked");
    }
    if (!entries.some((entry) => entry.name.toLowerCase().endsWith(".model"))) {
      throw new UnsafeInputError("The .3mf file does not contain a 3D model");
    }
  } else {
    // Binary STL: 80 byte header + uint32 count + 50 bytes per triangle.
    // ASCII STL starts with "solid". Everything else is rejected.
    const head = Buffer.from(data.subarray(0, 512)).toString("latin1");
    const isAscii =
      /^\s*solid/i.test(head) &&
      /facet|endsolid/i.test(
        Buffer.from(data.subarray(0, 4096)).toString("latin1"),
      );
    if (!isAscii) {
      if (data.byteLength < 84) throw new UnsafeInputError("Invalid STL file");
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const triangles = view.getUint32(80, true);
      if (84 + triangles * 50 > data.byteLength) {
        throw new UnsafeInputError("Invalid or truncated STL file");
      }
    }
  }
}

type Profile = Record<string, unknown>;

async function readProfile(path: string): Promise<Profile> {
  const parsed: unknown = JSON.parse(await readFile(path, "utf-8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SlicingError("Invalid profile file");
  }
  return parsed as Profile;
}

/**
 * Finds the parent profile `name`. Like OrcaSlicer, a chain stays inside the
 * vendor directory it started in (both vendors ship e.g. `fdm_machine_common`),
 * so the directory of the previous parent is searched first.
 */
function findInheritedProfile(
  configType: "machine" | "process" | "filament",
  name: string,
  preferredDir: string | undefined,
): { path: string; dir: string } {
  const dirs = preferredDir
    ? [preferredDir, ...BASE_CONFIG_DIRS.filter((d) => d !== preferredDir)]
    : BASE_CONFIG_DIRS;
  for (const dir of dirs) {
    const path = resolveInside(dir, configType, `${name}.json`);
    if (existsSync(path)) return { path, dir };
  }
  throw new SlicingError(`Base profile "${name}" is not available`);
}

/**
 * Flattens an OrcaSlicer profile by resolving its `inherits` chain against
 * the bundled base profiles and applying `overrides` on top. OrcaSlicer
 * profiles are flat key/value maps where a child value replaces the parent's
 * value entirely (arrays included), so a shallow merge is the correct one.
 */
export async function buildFullConfig(
  configType: "machine" | "process" | "filament",
  configFileName: string,
  overrides: Profile = {},
): Promise<Profile> {
  const profile = await readProfile(configFileName);
  let fullConfig: Profile = { ...profile, ...overrides };

  const seen = new Set<string>();
  let vendorDir: string | undefined;
  let nextInheritance: unknown = profile.inherits;
  while (nextInheritance) {
    if (seen.size >= MAX_INHERITANCE_DEPTH) {
      throw new SlicingError("Profile inheritance chain is too deep");
    }
    const name = assertSafeSegment(nextInheritance, "inherited profile name");
    if (seen.has(name)) throw new SlicingError("Profile inheritance loop");
    seen.add(name);

    const parent = findInheritedProfile(configType, name, vendorDir);
    vendorDir = parent.dir;
    Console.debug("Inheriting", name, "from", parent.path);
    const parsedInheritedConfig = await readProfile(parent.path);
    fullConfig = { ...parsedInheritedConfig, ...fullConfig };
    nextInheritance = parsedInheritedConfig.inherits;
  }
  // The chain is fully resolved now; the slicer must not try to look it up.
  delete fullConfig.inherits;
  return fullConfig;
}

function parseBed(machineConfig: Record<string, unknown>) {
  const area = machineConfig.printable_area;
  if (!Array.isArray(area)) return undefined;
  const points = area
    .map((point) => String(point).split("x").map(Number))
    .filter((point) => point.length === 2 && point.every(Number.isFinite))
    .map(([x, y]) => [x, y] as [number, number]);
  return points.length >= 3 ? points : undefined;
}

function slicerFailureMessage(output: string, jobDir: string): string {
  const interesting = output
    .split(/\r?\n/)
    .filter((line) =>
      /error|fail|cannot|can't|too large|outside|empty/i.test(line),
    )
    .slice(-4)
    .map((line) =>
      redactPaths(line.split(jobDir).join(""))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 300),
    )
    .filter(Boolean);
  return interesting.length > 0
    ? `Slicing failed: ${interesting.join(" | ")}`
    : "Slicing failed.";
}

function plateIndexFromName(name: string): number | null {
  const match = name.match(/plate_(\d+)\.gcode$/i);
  return match ? Number.parseInt(match[1], 10) : null;
}

async function collectPlates(
  output: JobMeta["output"],
  jobDir: string,
): Promise<JobPlate[]> {
  if (output.kind === "gcode") {
    return output.files.map((file, i) => {
      const index = plateIndexFromName(file) ?? i + 1;
      return {
        index,
        label: `Plate ${index}`,
        source: { kind: "gcode", file },
      };
    });
  }
  const buffer = await readFile(resolveInside(jobDir, output.file));
  return listZipEntries(buffer)
    .map((entry) => ({ entry, index: plateIndexFromName(entry.name) }))
    .filter(
      (item): item is { entry: (typeof item)["entry"]; index: number } =>
        item.index !== null &&
        /^Metadata\/plate_\d+\.gcode$/i.test(item.entry.name),
    )
    .sort((a, b) => a.index - b.index)
    .map(({ entry, index }) => ({
      index,
      label: `Plate ${index}`,
      source: { kind: "3mf", file: output.file, entry: entry.name },
    }));
}

/** Refuses jobs where the slicer reports objects outside the build plate. */
async function assertObjectsOnPlate(sliced3mf: string) {
  if (!existsSync(sliced3mf)) return;
  const archive = await readFile(sliced3mf);
  const entry = listZipEntries(archive).find(
    (e) => e.name === "Metadata/slice_info.config",
  );
  if (!entry) return;
  const sliceInfo = readZipEntry(archive, entry, 16 * 1024 * 1024).toString(
    "utf-8",
  );
  if (/key="outside"\s+value="true"/i.test(sliceInfo)) {
    throw new SlicingError(
      "Some objects do not fit on the build plate. Please use fewer or smaller objects.",
    );
  }
}

export async function sliceModels(
  models: ModelInput[],
  settings: PrintSettings,
): Promise<JobMeta> {
  ensureCleanupTimer();
  cleanupExpiredJobs().catch((error) => Console.error("Cleanup failed", error));

  if (!SLICER_EXECUTABLE_PATH) {
    Console.error("SLICER_EXECUTABLE_PATH is not set");
    throw new SlicingError("Slicer is not configured on the server");
  }
  if (!existsSync(SLICER_EXECUTABLE_PATH)) {
    Console.error(
      "SLICER_EXECUTABLE_PATH does not exist",
      SLICER_EXECUTABLE_PATH,
    );
    throw new SlicingError("Slicer is not available on the server");
  }

  // A 3MF only contributes its objects; each becomes a plain STL so that
  // 3MF files from any application behave exactly like STL uploads.
  const inputs: { data: Uint8Array; quantity: number }[] = [];
  for (const item of models) {
    if (getSupportedModelExtension(item.name) === ".3mf") {
      const meshes = extract3mfMeshes(
        Buffer.from(
          item.data.buffer,
          item.data.byteOffset,
          item.data.byteLength,
        ),
      );
      if (meshes.length === 0) {
        throw new UnsafeInputError(
          "The .3mf file does not contain any printable objects",
        );
      }
      for (const mesh of meshes) {
        inputs.push({ data: mesh.stl, quantity: item.quantity });
      }
    } else {
      inputs.push({ data: item.data, quantity: item.quantity });
    }
  }
  const totalObjects = inputs.reduce((sum, input) => sum + input.quantity, 0);
  if (totalObjects > MAX_TOTAL_INSTANCES) {
    throw new UnsafeInputError(
      `Too many objects (${totalObjects}, max. ${MAX_TOTAL_INSTANCES})`,
    );
  }

  const { printer, modelDefinition } = await findPrinter(
    settings.printerManufacturer,
    settings.printerModel,
    settings.printerName,
  );
  const { manufacturer, model } = modelDefinition;
  assertNozzleSize(printer, settings.nozzleSize);

  const buildPlateType = settings.buildPlateType ?? printer.defaultBuildPlate;
  const allowedPlates = new Set(
    [
      ...(modelDefinition.availableBuildPlates ?? []),
      printer.defaultBuildPlate,
    ].filter(Boolean),
  );
  if (buildPlateType && !allowedPlates.has(buildPlateType)) {
    throw new UnsafeInputError("Build plate not available for this printer");
  }

  const machineFile = machineConfigPath(
    manufacturer,
    model,
    settings.nozzleSize,
  );
  const processFile = await resolveProfilePath(
    manufacturer,
    model,
    "process",
    settings.nozzleSize,
    settings.processConfigFile,
  );
  const filamentFile = await resolveProfilePath(
    manufacturer,
    model,
    "filament",
    settings.nozzleSize,
    settings.filamentConfigFile,
  );

  return limiter.run(async () => {
    const { id, dir } = await createJobDirectory();
    try {
      const machineConfig = await buildFullConfig("machine", machineFile);
      const processConfig = await buildFullConfig("process", processFile, {
        enable_support: settings.needsSupports ? "1" : "0",
        support_type: "tree(auto)",
      });
      const filamentConfig = await buildFullConfig("filament", filamentFile);

      const machinePath = resolveInside(dir, "machine.json");
      const processPath = resolveInside(dir, "process.json");
      const filamentPath = resolveInside(dir, "filament.json");
      await writeFile(machinePath, JSON.stringify(machineConfig));
      await writeFile(processPath, JSON.stringify(processConfig));
      await writeFile(filamentPath, JSON.stringify(filamentConfig));

      // Inputs get server generated names; user supplied names never reach
      // the file system or the command line. Copies are created by loading
      // the file multiple times.
      const inputPaths: string[] = [];
      for (const [i, input] of inputs.entries()) {
        const inputPath = resolveInside(dir, `input_${i + 1}.stl`);
        await writeFile(inputPath, input.data);
        for (let copy = 0; copy < input.quantity; copy++)
          inputPaths.push(inputPath);
      }

      const isKlipper = printer.connection.type === "Klipper";
      const outputDir = resolveInside(dir, "out");
      await mkdir(outputDir);
      const output3mf = "output.gcode.3mf";

      const args = [
        "--orient",
        settings.autoOrient ? "1" : "0",
        "--arrange",
        "1",
        "--load-settings",
        `${machinePath};${processPath}`,
        "--load-filaments",
        filamentPath,
        ...(buildPlateType ? ["--curr-bed-type", buildPlateType] : []),
        "--slice",
        "0",
        "--debug",
        "2",
        "--ensure-on-bed",
        "--min-save",
        // The 3MF is also exported for Klipper printers: it contains the
        // slice report used to detect objects outside of the build plate.
        "--outputdir",
        outputDir,
        "--export-3mf",
        output3mf,
        ...inputPaths,
      ];

      Console.debug("Executing slicer", SLICER_EXECUTABLE_PATH, args);
      const result = await runProcess(SLICER_EXECUTABLE_PATH!, args, {
        timeoutMs: SLICE_TIMEOUT_SECONDS * 1000,
        cwd: dir,
      });

      if (result.timedOut) {
        throw new SlicingError("Slicing took too long and was cancelled.");
      }
      if (result.exitCode !== 0) {
        Console.error(
          "Slicer failed",
          result.exitCode,
          result.signal,
          result.output,
        );
        throw new SlicingError(slicerFailureMessage(result.output, dir));
      }

      await assertObjectsOnPlate(resolveInside(outputDir, output3mf));

      let output: JobMeta["output"];
      if (isKlipper) {
        const files = (await readdir(outputDir))
          .filter((name) => name.toLowerCase().endsWith(".gcode"))
          .sort(
            (a, b) =>
              (plateIndexFromName(a) ?? 0) - (plateIndexFromName(b) ?? 0),
          )
          .map((name) => `out/${name}`);
        if (files.length === 0)
          throw new SlicingError("Slicer produced no G-code");
        output = { kind: "gcode", files };
      } else {
        const file = `out/${output3mf}`;
        if (!existsSync(resolveInside(dir, file))) {
          throw new SlicingError("Slicer produced no output file");
        }
        output = { kind: "3mf", file };
      }

      const plates = await collectPlates(output, dir);
      const firstName = models[0]?.name ?? "model";
      const baseName =
        sanitizeFileName(
          firstName.substring(0, firstName.lastIndexOf(".")) || firstName,
        ) + (models.length > 1 ? `_and_${models.length - 1}_more` : "");

      const meta: JobMeta = {
        id,
        createdAt: Date.now(),
        printer: { manufacturer, model, name: printer.name },
        baseName,
        output,
        plates,
        bed: parseBed(machineConfig),
      };
      await saveJobMeta(meta);
      return meta;
    } catch (error) {
      await deleteJob(id).catch(() => undefined);
      throw error;
    }
  });
}
