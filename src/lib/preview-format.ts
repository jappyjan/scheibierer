/**
 * Compact binary format for toolpath previews.
 *
 * Layout:
 *   [0..4)   magic "GCP1"
 *   [4..8)   header byte length (uint32 LE, multiple of 4)
 *   header   UTF-8 JSON (PreviewHeader), padded with spaces
 *   data     per feature (in header order): Uint16 LE quantized line segment
 *            endpoints, 6 values (x1 y1 z1 x2 y2 z2) per segment.
 *
 * Real coordinates are `origin + q * scale` (millimetres, slicer coordinate
 * system: Z up).
 */

export interface PreviewStats {
  printTime?: string;
  filamentGrams?: number;
  filamentMillimeters?: number;
  layerCount?: number;
}

export interface PreviewFeatureHeader {
  name: string;
  segmentCount: number;
  /** layerEnds[i] = number of segments of this feature in layers 0..i */
  layerEnds: number[];
}

export interface PreviewHeader {
  version: 1;
  origin: [number, number, number];
  scale: [number, number, number];
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  layerZ: number[];
  features: PreviewFeatureHeader[];
  stats: PreviewStats;
  /** Printable area polygon of the bed, if known. */
  bed?: Array<[number, number]>;
  /** True if short segments were merged to stay within the budget. */
  simplified: boolean;
  /** Number of extrusion segments before simplification. */
  sourceSegmentCount: number;
}

export interface PreviewFeature extends PreviewFeatureHeader {
  positions: Uint16Array;
}

export interface PreviewData {
  header: PreviewHeader;
  features: PreviewFeature[];
}

const MAGIC = 0x31504347; // "GCP1" little endian

function isLittleEndianHost() {
  return new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
}

export function encodePreview(data: PreviewData): Uint8Array {
  const header: PreviewHeader = {
    ...data.header,
    features: data.features.map(({ name, segmentCount, layerEnds }) => ({
      name,
      segmentCount,
      layerEnds,
    })),
  };
  let headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const paddedLength = Math.ceil(headerBytes.length / 4) * 4;
  if (paddedLength !== headerBytes.length) {
    const padded = new Uint8Array(paddedLength).fill(0x20);
    padded.set(headerBytes);
    headerBytes = padded;
  }

  const dataLength = data.features.reduce(
    (sum, feature) => sum + feature.segmentCount * 6 * 2,
    0,
  );
  const out = new Uint8Array(8 + headerBytes.length + dataLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, headerBytes.length, true);
  out.set(headerBytes, 8);

  let offset = 8 + headerBytes.length;
  for (const feature of data.features) {
    const values = feature.positions.subarray(0, feature.segmentCount * 6);
    if (isLittleEndianHost()) {
      out.set(
        new Uint8Array(values.buffer, values.byteOffset, values.byteLength),
        offset,
      );
    } else {
      for (let i = 0; i < values.length; i++) {
        view.setUint16(offset + i * 2, values[i], true);
      }
    }
    offset += values.length * 2;
  }
  return out;
}

export function decodePreview(buffer: ArrayBuffer): PreviewData {
  if (buffer.byteLength < 8) throw new Error("Invalid preview data");
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== MAGIC)
    throw new Error("Invalid preview data");
  const headerLength = view.getUint32(4, true);
  if (8 + headerLength > buffer.byteLength)
    throw new Error("Invalid preview data");
  const header = JSON.parse(
    new TextDecoder().decode(new Uint8Array(buffer, 8, headerLength)),
  ) as PreviewHeader;

  const littleEndianHost = isLittleEndianHost();

  let offset = 8 + headerLength;
  const features: PreviewFeature[] = header.features.map((feature) => {
    const count = feature.segmentCount * 6;
    if (offset + count * 2 > buffer.byteLength) {
      throw new Error("Truncated preview data");
    }
    let positions: Uint16Array;
    if (littleEndianHost) {
      positions = new Uint16Array(buffer, offset, count);
    } else {
      positions = new Uint16Array(count);
      for (let i = 0; i < count; i++) {
        positions[i] = view.getUint16(offset + i * 2, true);
      }
    }
    offset += count * 2;
    return { ...feature, positions };
  });

  return { header, features };
}
