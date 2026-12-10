import { readFile } from "node:fs/promises";
import { Client as FTPClient } from "basic-ftp";
import {
  type BambulabFTPConnectionDetails,
  type KlipperConnectionDetails,
  type PrinterWithConnectionDefinition,
  isPrinterWithBambuLabFTPConnectionDetails,
  isPrinterWithKlipperConnectionDetails,
} from "../types/printer";
import { Console } from "../utils/console";
import { LOG_LEVEL } from "../utils/config";
import type { JobMeta } from "./jobs";
import { jobFile } from "./jobs";
import { randomBytes } from "node:crypto";
import { TLSSocket } from "node:tls";
import { sanitizeFileName } from "./paths";

const UPLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const BAMBU_FTPS_PORT = 990;

/** An error with a message that is safe to show to the user. */
export class PrinterUploadError extends Error {}

export function normalizeFingerprint(value: string): string {
  return value.replace(/[^a-fA-F0-9]/g, "").toUpperCase();
}

function monthFolder() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function uniqueSuffix() {
  return randomBytes(3).toString("hex");
}

async function uploadToBambuLab(
  printer: PrinterWithConnectionDefinition<BambulabFTPConnectionDetails>,
  meta: JobMeta,
): Promise<string[]> {
  if (meta.output.kind !== "3mf") throw new Error("Unexpected slicer output");

  const client = new FTPClient(UPLOAD_TIMEOUT_MS);
  client.ftp.verbose = LOG_LEVEL === "debug";
  try {
    const { ipAddress, accessCode, certificateFingerprint, port } =
      printer.connection;
    // Bambu Lab printers present a certificate issued by Bambu's own CA, so
    // it cannot be verified against the system CAs. Instead the certificate
    // is pinned by its fingerprint (if configured) before the access code is
    // sent.
    await client.connectImplicitTLS(ipAddress, port || BAMBU_FTPS_PORT, {
      rejectUnauthorized: false,
    });
    const socket = client.ftp.socket;
    const actual =
      socket instanceof TLSSocket
        ? normalizeFingerprint(socket.getPeerCertificate().fingerprint256 ?? "")
        : "";
    if (certificateFingerprint) {
      const expected = normalizeFingerprint(certificateFingerprint);
      if (!actual || actual !== expected) {
        Console.error(
          `Certificate of printer "${printer.name}" does not match the configured fingerprint. Got ${actual || "none"}.`,
        );
        throw new PrinterUploadError(
          "The printer's certificate has changed. Upload aborted for security reasons; please contact the FabLab staff.",
        );
      }
    } else {
      Console.warn(
        `Printer "${printer.name}" has no certificateFingerprint configured; set it to "${actual}" to enable certificate pinning.`,
      );
    }
    await client.sendIgnoringError("OPTS UTF8 ON");
    await client.login("bblp", accessCode);
    await client.useDefaultSettings();
    Console.debug("Connected to printer");

    const folder = monthFolder();
    const fileName = `${sanitizeFileName(meta.baseName)}_${uniqueSuffix()}.gcode.3mf`;
    await client.ensureDir(folder);
    await client.uploadFrom(jobFile(meta.id, meta.output.file), fileName);
    return [`${folder}/${fileName}`];
  } finally {
    client.close();
  }
}

async function uploadToKlipper(
  printer: PrinterWithConnectionDefinition<KlipperConnectionDetails>,
  meta: JobMeta,
): Promise<string[]> {
  if (meta.output.kind !== "gcode") throw new Error("Unexpected slicer output");

  const { host, port, routePrefix, apiKey } = printer.connection;
  const base = new URL(`http://${host}:${port}`);
  const prefix = (routePrefix ?? "")
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
  const url = new URL(
    `${prefix ? `/${prefix}` : ""}/server/files/upload`,
    base,
  );

  const folder = monthFolder();
  const suffix = uniqueSuffix();
  const uploaded: string[] = [];
  for (const plate of meta.plates) {
    if (plate.source.kind !== "gcode") continue;
    const destination = `${folder}/${sanitizeFileName(meta.baseName)}_plate${plate.index}_${suffix}.gcode`;
    const formData = new FormData();
    formData.append(
      "file",
      new Blob([await readFile(jobFile(meta.id, plate.source.file))]),
      destination,
    );

    Console.debug("Uploading G-code to Klipper", url.toString(), destination);
    const response = await fetch(url, {
      method: "POST",
      body: formData,
      headers: apiKey ? { "X-Api-Key": apiKey } : undefined,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      redirect: "error",
    });
    if (!response.ok) {
      Console.error(
        "Failed to upload to Klipper",
        response.status,
        response.statusText,
      );
      throw new PrinterUploadError(
        `Upload to printer failed (HTTP ${response.status})`,
      );
    }
    uploaded.push(destination);
  }
  return uploaded;
}

export async function uploadJobToPrinter(
  printer: PrinterWithConnectionDefinition,
  meta: JobMeta,
): Promise<string[]> {
  if (isPrinterWithBambuLabFTPConnectionDetails(printer)) {
    return uploadToBambuLab(printer, meta);
  }
  if (isPrinterWithKlipperConnectionDetails(printer)) {
    return uploadToKlipper(printer, meta);
  }
  throw new Error("Unsupported printer connection type");
}
