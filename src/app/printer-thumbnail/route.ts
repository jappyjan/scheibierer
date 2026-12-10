import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { NextRequest } from "next/server";
import {
  SLICER_CONFIGS_DIR,
  UnsafeInputError,
  assertSafeSegment,
  resolveInside,
} from "@/server/paths";
import { guardApiRequest } from "@/server/http";

export async function GET(req: NextRequest) {
  const rejected = await guardApiRequest(req, { mutation: false });
  if (rejected) return rejected;
  const searchParams = req.nextUrl.searchParams;
  try {
    const manufacturer = assertSafeSegment(
      searchParams.get("manufacturer"),
      "manufacturer",
    );
    const model = assertSafeSegment(searchParams.get("model"), "model");
    const thumbnailPath = resolveInside(
      SLICER_CONFIGS_DIR,
      manufacturer,
      model,
      "thumbnail.png",
    );

    if (!existsSync(thumbnailPath)) {
      return Response.json({ error: "Thumbnail not found" }, { status: 404 });
    }

    return new Response(await readFile(thumbnailPath), {
      headers: {
        "content-type": "image/png",
        "cache-control": "public, max-age=3600",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof UnsafeInputError) {
      return Response.json({ error: "Invalid request" }, { status: 400 });
    }
    throw error;
  }
}
