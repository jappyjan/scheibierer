import type { NextRequest } from "next/server";
import { getPlatePreview } from "@/server/preview";
import { assertJobId } from "@/server/jobs";
import { UnsafeInputError } from "@/server/paths";
import { BusyError } from "@/server/process";
import { Console } from "@/utils/console";
import { guardApiRequest } from "@/server/http";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ jobId: string; plate: string }> },
) {
  const rejected = await guardApiRequest(request, { mutation: false });
  if (rejected) return rejected;
  const { jobId, plate } = await context.params;
  try {
    assertJobId(jobId);
    if (!/^\d{1,3}$/.test(plate)) throw new UnsafeInputError("Invalid plate");
    const maxParam = request.nextUrl.searchParams.get("max");
    const maxSegments =
      maxParam && /^\d{1,8}$/.test(maxParam) ? Number(maxParam) : 1_000_000;

    const body = await getPlatePreview(jobId, Number(plate), maxSegments);
    return new Response(body as BodyInit, {
      headers: {
        "content-type": "application/octet-stream",
        "cache-control": "private, max-age=600",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof UnsafeInputError) {
      return Response.json({ error: error.message }, { status: 404 });
    }
    if (error instanceof BusyError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    Console.error("Failed to build preview", error);
    return Response.json({ error: "Failed to build preview" }, { status: 500 });
  }
}
