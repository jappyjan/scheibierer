import { Console } from "@/utils/console";
import { errorResponse } from "@/server/api-errors";
import { guardApiRequest, jsonSuccess } from "@/server/http";
import { deleteJob } from "@/server/jobs";

export const runtime = "nodejs";

/** Discards a sliced job that will not be printed. */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ jobId: string }> },
) {
  const rejected = await guardApiRequest(request, { mutation: true });
  if (rejected) return rejected;
  try {
    const { jobId } = await params;
    await deleteJob(jobId);
    return jsonSuccess(null);
  } catch (error) {
    Console.debug("Discard failed", error);
    return errorResponse(error, "Failed to discard job");
  }
}
