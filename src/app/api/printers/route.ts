import { errorResponse } from "@/server/api-errors";
import { guardApiRequest, jsonSuccess } from "@/server/http";
import { getAllPrinterDefinitions } from "@/server/printer-definitions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const rejected = await guardApiRequest(request, { mutation: false });
  if (rejected) return rejected;
  try {
    return jsonSuccess(await getAllPrinterDefinitions());
  } catch (error) {
    return errorResponse(error, "Failed to load printers");
  }
}
