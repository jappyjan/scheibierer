import { z } from "zod";

// Zod schemas
const shortString = (max: number) => z.string().trim().min(1).max(max);

export const PrintSettingsSchema = z.object({
  printerManufacturer: shortString(200),
  printerModel: shortString(200),
  printerName: shortString(200),
  nozzleSize: z.number().positive().max(10),
  processConfigFile: shortString(1000),
  filamentConfigFile: shortString(1000),
  needsSupports: z.boolean(),
  buildPlateType: shortString(100).optional(),
  autoOrient: z.boolean().default(true),
});

// TypeScript types from Zod schemas
export type PrintSettings = z.infer<typeof PrintSettingsSchema>;

export interface BambulabFTPConnectionDetails {
  type: "BambuLab FTP";
  ipAddress: string;
  accessCode: string;
  /** FTPS port, 990 unless the printer is reached through port forwarding. */
  port?: number | null;
  /**
   * SHA-256 fingerprint of the printer's TLS certificate (hex, colons
   * optional). When set, uploads are refused if the printer presents any other
   * certificate. Run `npm run printer-fingerprint -- <ip>` to read it.
   */
  certificateFingerprint?: string | null;
}

export interface KlipperConnectionDetails {
  type: "Klipper";
  host: string;
  port: number;
  routePrefix: string | null;
  apiKey: string | null;
}

export interface PrinterDefinition {
  name: string;
  availableNozzleSizes: number[];
  availableMaterials: string[];
  defaultBuildPlate: string;
  popups?: {
    onSelect?: {
      title: { english: string; german: string };
      description: { english: string; german: string };
    };
  };
}

export function isPrinterWithBambuLabFTPConnectionDetails(
  printer: PrinterWithConnectionDefinition,
): printer is PrinterWithConnectionDefinition<BambulabFTPConnectionDetails> {
  return printer.connection.type === "BambuLab FTP";
}

export function isPrinterWithKlipperConnectionDetails(
  printer: PrinterWithConnectionDefinition,
): printer is PrinterWithConnectionDefinition<KlipperConnectionDetails> {
  return printer.connection.type === "Klipper";
}

type AnyConnectionType =
  BambulabFTPConnectionDetails | KlipperConnectionDetails;
export interface PrinterWithConnectionDefinition<
  TConnectionType extends AnyConnectionType = AnyConnectionType,
> extends PrinterDefinition {
  connection: TConnectionType;
}

export interface PrinterModelDefinition {
  manufacturer: string;
  model: string;
  imagePath: string;
  printers: PrinterWithConnectionDefinition[];
  availableBuildPlates: string[];
}

export type PrinterWithModelDefinition = Omit<
  PrinterModelDefinition,
  "printers"
> &
  PrinterDefinition;

export type PrinterWithConnectionAndModelDefinition = Omit<
  PrinterModelDefinition,
  "printers"
> &
  PrinterWithConnectionDefinition;

export interface ConfigurationFile {
  name: string;
  /** Path relative to the slicer-configs directory */
  path: string;
}

export interface PrinterConfigurations {
  filament: ConfigurationFile[];
  process: ConfigurationFile[];
}

export interface SlicedPlate {
  index: number;
  label: string;
}

export interface SliceJobSummary {
  jobId: string;
  plates: SlicedPlate[];
  /** Seconds since epoch (ms) at which the job gets deleted. */
  expiresAt: number;
}
