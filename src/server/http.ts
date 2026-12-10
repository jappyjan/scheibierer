import { NextResponse } from "next/server";
import { ALLOWED_ORIGINS } from "../utils/config";
import { isAuthenticatedRequest } from "./auth";
import { sendError, sendSuccess } from "../utils/backend";

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function jsonError(status: number, message: string) {
  return NextResponse.json(sendError(message), {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export function jsonSuccess<T>(data: T) {
  return NextResponse.json(sendSuccess(data), {
    headers: { "Cache-Control": "no-store" },
  });
}

function requestHost(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-host");
  const host = forwarded?.split(",")[0]?.trim() || request.headers.get("host");
  return host ? host.toLowerCase() : null;
}

/**
 * CSRF protection for state changing requests: browsers always send an Origin
 * header on cross-site POST/DELETE requests, so it has to match this server
 * (or one of ALLOWED_ORIGINS). Requests without an Origin header do not come
 * from a cross-site browser context.
 */
export function isAllowedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) {
    return request.headers.get("sec-fetch-site") !== "cross-site";
  }
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (ALLOWED_ORIGINS.includes(parsed.origin.toLowerCase())) return true;
  return parsed.host.toLowerCase() === requestHost(request);
}

/**
 * Common checks for every API route. Returns a response if the request must
 * be rejected, or null if it may proceed.
 */
export async function guardApiRequest(
  request: Request,
  { mutation }: { mutation: boolean },
): Promise<NextResponse | null> {
  if (mutation && !isAllowedOrigin(request)) {
    return jsonError(403, "Request origin not allowed");
  }
  if (!(await isAuthenticatedRequest(request))) {
    return jsonError(401, "Not logged in");
  }
  return null;
}

/**
 * Parses a multipart body while enforcing a hard size limit, also for
 * requests without (or with a lying) Content-Length header.
 */
export async function readLimitedFormData(
  request: Request,
  maxBytes: number,
): Promise<FormData> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    throw new HttpError(415, "Expected multipart/form-data");
  }
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpError(413, "Upload too large");
  }
  if (!request.body) throw new HttpError(400, "Empty request");

  let received = 0;
  const limited = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (received > maxBytes) {
          controller.error(new HttpError(413, "Upload too large"));
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
  try {
    return await new Response(limited, {
      headers: { "content-type": contentType },
    }).formData();
  } catch (error) {
    if (received > maxBytes) throw new HttpError(413, "Upload too large");
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "Invalid form data");
  }
}
