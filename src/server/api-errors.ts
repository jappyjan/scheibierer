import { z } from "zod";
import { Console } from "../utils/console";
import { HttpError, jsonError } from "./http";
import { UnsafeInputError } from "./paths";
import { BusyError } from "./process";
import { SlicingError } from "./slicer";

/**
 * Turns an error into a JSON response. Only messages of errors we raised on
 * purpose are shown to the user; everything else is logged and hidden.
 */
export function errorResponse(error: unknown, fallback: string) {
  if (error instanceof HttpError) return jsonError(error.status, error.message);
  if (error instanceof UnsafeInputError) return jsonError(400, error.message);
  if (error instanceof SlicingError) return jsonError(422, error.message);
  if (error instanceof BusyError) return jsonError(503, error.message);
  if (error instanceof z.ZodError) return jsonError(400, "Invalid request");
  Console.error(fallback, error);
  return jsonError(500, fallback);
}
