import { z } from "zod";
import { PrintSettingsSchema, type SliceJobSummary } from "@/types/printer";
import { Console } from "@/utils/console";
import {
  MAX_FILE_SIZE_MB,
  MAX_FILES,
  MAX_REQUEST_BODY_MB,
  MAX_TOTAL_INSTANCES,
} from "@/utils/config";
import { errorResponse } from "@/server/api-errors";
import {
  HttpError,
  guardApiRequest,
  jsonSuccess,
  readLimitedFormData,
} from "@/server/http";
import { jobTtlMs } from "@/server/jobs";
import {
  getSupportedModelExtension,
  sliceModels,
  validateModelData,
  type ModelInput,
} from "@/server/slicer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const QuantitySchema = z.coerce.number().int().min(1).max(MAX_TOTAL_INSTANCES);

function field(formData: FormData, name: string) {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
}

export async function POST(request: Request) {
  const rejected = await guardApiRequest(request, { mutation: true });
  if (rejected) return rejected;

  try {
    const formData = await readLimitedFormData(
      request,
      MAX_REQUEST_BODY_MB * 1024 * 1024,
    );
    const files = formData.getAll("files");
    const quantities = formData.getAll("quantities");
    if (files.length === 0) throw new HttpError(400, "No file provided");
    if (files.length > MAX_FILES) {
      throw new HttpError(400, `Too many files (max. ${MAX_FILES})`);
    }
    if (quantities.length !== files.length) {
      throw new HttpError(400, "Invalid request");
    }

    const models: ModelInput[] = [];
    let totalInstances = 0;
    for (const [i, file] of files.entries()) {
      if (!(file instanceof File)) throw new HttpError(400, "Invalid file");
      const extension = getSupportedModelExtension(file.name);
      if (!extension) {
        throw new HttpError(
          400,
          "Unsupported file type. Please upload .stl or .3mf files.",
        );
      }
      if (file.size > MAX_FILE_SIZE_MB * 1024 * 1024) {
        throw new HttpError(
          413,
          `File too large (max. ${MAX_FILE_SIZE_MB} MB)`,
        );
      }
      const quantity = QuantitySchema.parse(quantities[i]);
      totalInstances += quantity;
      const data = new Uint8Array(await file.arrayBuffer());
      validateModelData(extension, data);
      models.push({ name: file.name.slice(0, 255), data, quantity });
    }
    if (totalInstances > MAX_TOTAL_INSTANCES) {
      throw new HttpError(
        400,
        `Too many objects (max. ${MAX_TOTAL_INSTANCES})`,
      );
    }

    const settings = PrintSettingsSchema.parse({
      printerManufacturer: field(formData, "printer_manufacturer"),
      printerModel: field(formData, "printer_model"),
      printerName: field(formData, "printer_name"),
      nozzleSize: Number.parseFloat(
        field(formData, "settings_nozzleSize") ?? "",
      ),
      processConfigFile: field(formData, "settings_processConfigFile"),
      filamentConfigFile: field(formData, "settings_filamentConfigFile"),
      needsSupports: field(formData, "settings_needsSupports") === "true",
      buildPlateType: field(formData, "settings_buildPlateType") || undefined,
      autoOrient: field(formData, "settings_autoOrient") !== "false",
    });
    Console.debug("Slice request", settings);

    const meta = await sliceModels(models, settings);
    const summary: SliceJobSummary = {
      jobId: meta.id,
      plates: meta.plates.map(({ index, label }) => ({ index, label })),
      expiresAt: meta.createdAt + jobTtlMs(),
    };
    return jsonSuccess(summary);
  } catch (error) {
    return errorResponse(
      error,
      "Slicing failed. Please check your model and settings.",
    );
  }
}
