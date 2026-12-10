import { useEffect, useState } from "react";
import { fetchPrinterConfigurations, fetchPrinters } from "@/lib/api-client";
import type {
  PrinterConfigurations,
  PrinterWithModelDefinition,
} from "@/types/printer";

let printersCache: PrinterWithModelDefinition[] | null = null;
const configsCache = new Map<string, PrinterConfigurations>();

export function usePrinters() {
  const [printers, setPrinters] = useState<PrinterWithModelDefinition[]>(
    printersCache ?? [],
  );
  const [isFetching, setIsFetching] = useState(printersCache === null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (printersCache) return;
    let cancelled = false;
    fetchPrinters()
      .then((response) => {
        if (cancelled) return;
        if (response.status !== "success") {
          setError(response.error);
          return;
        }
        printersCache = response.data;
        setPrinters(response.data);
      })
      .catch(() => !cancelled && setError("Failed to load printers"))
      .finally(() => !cancelled && setIsFetching(false));
    return () => {
      cancelled = true;
    };
  }, []);

  return { printers, isFetching, error };
}

export function usePrinterConfigs(
  manufacturer: string | null,
  model: string | null,
  nozzleSize: number | null,
) {
  const cacheKey =
    manufacturer && model && nozzleSize
      ? `${manufacturer}\n${model}\n${nozzleSize}`
      : null;
  const [result, setResult] = useState<{
    key: string | null;
    configs: PrinterConfigurations | null;
    error: string | null;
  }>({ key: null, configs: null, error: null });

  useEffect(() => {
    if (!cacheKey || configsCache.has(cacheKey)) return;
    let cancelled = false;
    fetchPrinterConfigurations(manufacturer!, model!, nozzleSize!)
      .then((response) => {
        if (cancelled) return;
        if (response.status !== "success") {
          setResult({ key: cacheKey, configs: null, error: response.error });
          return;
        }
        configsCache.set(cacheKey, response.data);
        setResult({ key: cacheKey, configs: response.data, error: null });
      })
      .catch(() => {
        if (!cancelled) {
          setResult({
            key: cacheKey,
            configs: null,
            error: "Failed to load configurations",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [cacheKey, manufacturer, model, nozzleSize]);

  if (!cacheKey) return { configs: null, isFetching: false, error: null };
  const cached = configsCache.get(cacheKey);
  if (cached) return { configs: cached, isFetching: false, error: null };
  if (result.key === cacheKey) {
    return { configs: result.configs, isFetching: false, error: result.error };
  }
  return { configs: null, isFetching: true, error: null };
}
