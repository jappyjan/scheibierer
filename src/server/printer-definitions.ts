import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import type {
  ConfigurationFile,
  PrinterConfigurations,
  PrinterModelDefinition,
  PrinterWithConnectionDefinition,
  PrinterWithModelDefinition,
} from "../types/printer";
import { Console } from "../utils/console";
import {
  SLICER_CONFIGS_DIR,
  UnsafeInputError,
  assertSafeSegment,
  resolveInside,
} from "./paths";

export async function getPrinterModelDefinition(
  manufacturer: string,
  model: string,
): Promise<PrinterModelDefinition> {
  assertSafeSegment(manufacturer, "manufacturer");
  assertSafeSegment(model, "model");
  const printerConfigPath = resolveInside(
    SLICER_CONFIGS_DIR,
    manufacturer,
    model,
    "printers.json",
  );

  if (!existsSync(printerConfigPath)) {
    Console.error(`Printer config not found at "${printerConfigPath}"`);
    throw new UnsafeInputError("Printer config not found");
  }

  const config = JSON.parse(await readFile(printerConfigPath, "utf-8")) as Omit<
    PrinterModelDefinition,
    "imagePath" | "manufacturer" | "model"
  >;

  const query = new URLSearchParams({ manufacturer, model });
  return {
    ...config,
    manufacturer,
    model,
    imagePath: `/printer-thumbnail?${query.toString()}`,
  };
}

async function listVisibleEntries(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries
    .filter((entry) => !entry.name.startsWith("."))
    .map((entry) => entry.name);
}

export async function getAllPrinterDefinitions(): Promise<
  PrinterWithModelDefinition[]
> {
  const manufacturers = await listVisibleEntries(SLICER_CONFIGS_DIR);
  const definitions: PrinterModelDefinition[] = [];
  for (const manufacturer of manufacturers) {
    const manufacturerDir = resolveInside(SLICER_CONFIGS_DIR, manufacturer);
    if (!(await stat(manufacturerDir)).isDirectory()) continue;
    for (const model of await listVisibleEntries(manufacturerDir)) {
      try {
        definitions.push(await getPrinterModelDefinition(manufacturer, model));
      } catch (error) {
        Console.warn("Skipping printer model", manufacturer, model, error);
      }
    }
  }

  // Never expose connection details (IP addresses, access codes, API keys)
  // to the browser.
  return definitions.flatMap((model) =>
    model.printers.map((printer) => ({
      manufacturer: model.manufacturer,
      model: model.model,
      imagePath: model.imagePath,
      availableBuildPlates: model.availableBuildPlates,
      name: printer.name,
      availableNozzleSizes: printer.availableNozzleSizes,
      availableMaterials: printer.availableMaterials,
      defaultBuildPlate: printer.defaultBuildPlate,
      popups: printer.popups,
    })),
  );
}

export async function findPrinter(
  manufacturer: string,
  model: string,
  name: string,
): Promise<{
  modelDefinition: PrinterModelDefinition;
  printer: PrinterWithConnectionDefinition;
}> {
  const modelDefinition = await getPrinterModelDefinition(manufacturer, model);
  const printer = modelDefinition.printers.find((p) => p.name === name);
  if (!printer) throw new UnsafeInputError("Printer not found");
  return { modelDefinition, printer };
}

export function assertNozzleSize(
  printer: PrinterWithConnectionDefinition,
  nozzleSize: number,
) {
  if (!printer.availableNozzleSizes.includes(nozzleSize)) {
    throw new UnsafeInputError("Nozzle size not available for this printer");
  }
}

export function configTypeDirectory(
  manufacturer: string,
  model: string,
  type: "machine" | "process" | "filament",
) {
  assertSafeSegment(manufacturer, "manufacturer");
  assertSafeSegment(model, "model");
  return resolveInside(SLICER_CONFIGS_DIR, manufacturer, model, type);
}

/** Directory holding the process or filament profiles for a nozzle size. */
export function configDirectoryForNozzle(
  manufacturer: string,
  model: string,
  type: "process" | "filament",
  nozzleSize: number,
): string {
  const typeDir = configTypeDirectory(manufacturer, model, type);
  const nozzleDir = resolveInside(typeDir, String(nozzleSize));
  if (type === "process" || existsSync(nozzleDir)) return nozzleDir;
  return resolveInside(typeDir, "generic");
}

/**
 * Resolves a profile path sent by the browser (relative to the slicer-configs
 * directory) and verifies it is one of the profiles offered for this
 * printer + nozzle combination.
 */
export async function resolveProfilePath(
  manufacturer: string,
  model: string,
  type: "process" | "filament",
  nozzleSize: number,
  relativePath: string,
): Promise<string> {
  const allowedDirectory = configDirectoryForNozzle(
    manufacturer,
    model,
    type,
    nozzleSize,
  );
  const candidate = resolveInside(
    SLICER_CONFIGS_DIR,
    relativePath.replace(/^[/\\]+/, ""),
  );
  const fileName = resolveInside(allowedDirectory, candidate);
  if (
    extname(fileName).toLowerCase() !== ".json" ||
    !existsSync(fileName) ||
    !(await stat(fileName)).isFile()
  ) {
    throw new UnsafeInputError(`Invalid ${type} profile`);
  }
  return fileName;
}

export function machineConfigPath(
  manufacturer: string,
  model: string,
  nozzleSize: number,
): string {
  const machineDir = configTypeDirectory(manufacturer, model, "machine");
  const fileName = resolveInside(machineDir, `${nozzleSize} nozzle.json`);
  if (!existsSync(fileName)) {
    throw new UnsafeInputError(
      "Machine profile not found for this nozzle size",
    );
  }
  return fileName;
}

async function readProfiles(directory: string): Promise<ConfigurationFile[]> {
  if (!existsSync(directory)) return [];
  const names = (await listVisibleEntries(directory)).filter(
    (name) => extname(name).toLowerCase() === ".json",
  );
  const profiles = await Promise.all(
    names.map(async (name) => {
      const fullPath = resolveInside(directory, name);
      const content = JSON.parse(await readFile(fullPath, "utf-8"));
      return {
        path: fullPath.substring(SLICER_CONFIGS_DIR.length),
        name: typeof content.name === "string" ? content.name : name,
      };
    }),
  );
  return profiles.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getPrinterConfigurations(
  manufacturer: string,
  model: string,
  nozzleSize: number,
): Promise<PrinterConfigurations> {
  const modelDefinition = await getPrinterModelDefinition(manufacturer, model);
  const nozzleAvailable = modelDefinition.printers.some((printer) =>
    printer.availableNozzleSizes.includes(nozzleSize),
  );
  if (!nozzleAvailable) {
    throw new UnsafeInputError("Nozzle size not available for this printer");
  }

  const [filament, process] = await Promise.all([
    readProfiles(
      configDirectoryForNozzle(manufacturer, model, "filament", nozzleSize),
    ),
    readProfiles(
      configDirectoryForNozzle(manufacturer, model, "process", nozzleSize),
    ),
  ]);
  return { filament, process };
}
