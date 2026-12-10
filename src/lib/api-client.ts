import type {
  PrinterConfigurations,
  PrinterWithModelDefinition,
  SliceJobSummary,
} from "@/types/printer";
import type { BackendResponse } from "@/utils/backend";

async function request<T>(
  input: string,
  init?: RequestInit,
): Promise<BackendResponse<T>> {
  let response: Response;
  try {
    response = await fetch(input, { ...init, credentials: "same-origin" });
  } catch {
    return {
      status: "error",
      error: "Verbindung fehlgeschlagen | Connection failed",
    };
  }
  if (response.status === 401) {
    // Session expired: go to the login page and come back afterwards.
    // A full page load is intended here (the login page is server rendered).
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(
      `/login?next=${encodeURIComponent(window.location.pathname)}`,
    );
    return { status: "error", error: "Nicht angemeldet | Not logged in" };
  }
  if (response.status === 413) {
    return {
      status: "error",
      error: "Dateien zu groß | Files too large",
    };
  }
  try {
    return (await response.json()) as BackendResponse<T>;
  } catch {
    return {
      status: "error",
      error: `Serverfehler | Server error (${response.status})`,
    };
  }
}

export function fetchPrinters() {
  return request<PrinterWithModelDefinition[]>("/api/printers");
}

export function fetchPrinterConfigurations(
  manufacturer: string,
  model: string,
  nozzleSize: number,
) {
  const params = new URLSearchParams({
    manufacturer,
    model,
    nozzleSize: String(nozzleSize),
  });
  return request<PrinterConfigurations>(`/api/printers/configs?${params}`);
}

export function sliceFiles(formData: FormData) {
  return request<SliceJobSummary>("/api/slice", {
    method: "POST",
    body: formData,
  });
}

export function printSlicedJob(jobId: string) {
  return request<{ fileNames: string[] }>(
    `/api/jobs/${encodeURIComponent(jobId)}/print`,
    { method: "POST" },
  );
}

export function discardSlicedJob(jobId: string) {
  // keepalive lets this finish while the page is being closed.
  return request<null>(`/api/jobs/${encodeURIComponent(jobId)}`, {
    method: "DELETE",
    keepalive: true,
  });
}
