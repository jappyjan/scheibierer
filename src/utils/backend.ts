export interface BackendSuccessResponse<TData> {
  status: "success";
  data: TData;
}

export interface BackendErrorResponse {
  status: "error";
  error: string;
}

export type BackendResponse<TData> =
  BackendSuccessResponse<TData> | BackendErrorResponse;

export function sendError(error: string | string[]): BackendErrorResponse {
  return {
    status: "error",
    error: Array.isArray(error) ? error.join("\n") : error,
  };
}

export function sendSuccess<TData>(data: TData): BackendSuccessResponse<TData> {
  return { status: "success", data };
}
