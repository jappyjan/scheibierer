import { Console } from "@/utils/console";
import { errorResponse } from "@/server/api-errors";
import { guardApiRequest, jsonSuccess } from "@/server/http";
import { deleteJob, loadJobMeta } from "@/server/jobs";
import { findPrinter } from "@/server/printer-definitions";
import {
  PrinterUploadError,
  uploadJobToPrinter,
} from "@/server/printer-upload";
import { jsonError } from "@/server/http";

export const runtime = "nodejs";

/** Sends a sliced job to its printer and deletes it afterwards. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ jobId: string }> },
) {
  const rejected = await guardApiRequest(request, { mutation: true });
  if (rejected) return rejected;
  try {
    const { jobId } = await params;
    const meta = await loadJobMeta(jobId);
    // Connection details always come from the server side configuration.
    const { printer } = await findPrinter(
      meta.printer.manufacturer,
      meta.printer.model,
      meta.printer.name,
    );
    const fileNames = await uploadJobToPrinter(printer, meta);
    await deleteJob(meta.id).catch((error) =>
      Console.error("Failed to delete job", error),
    );
    return jsonSuccess({ fileNames });
  } catch (error) {
    if (error instanceof PrinterUploadError) {
      Console.error("Printer upload failed", error);
      return jsonError(502, error.message);
    }
    return errorResponse(
      error,
      "Upload to the printer failed. Is the printer switched on and connected?",
    );
  }
}
