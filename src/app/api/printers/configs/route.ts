import { errorResponse } from "@/server/api-errors";
import { guardApiRequest, jsonError, jsonSuccess } from "@/server/http";
import { getPrinterConfigurations } from "@/server/printer-definitions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const rejected = await guardApiRequest(request, { mutation: false });
  if (rejected) return rejected;
  const params = new URL(request.url).searchParams;
  const manufacturer = params.get("manufacturer");
  const model = params.get("model");
  const nozzleSize = Number.parseFloat(params.get("nozzleSize") ?? "");
  if (!manufacturer || !model || !Number.isFinite(nozzleSize)) {
    return jsonError(400, "Invalid request");
  }
  try {
    return jsonSuccess(
      await getPrinterConfigurations(manufacturer, model, nozzleSize),
    );
  } catch (error) {
    return errorResponse(error, "Failed to load printer configurations");
  }
}
