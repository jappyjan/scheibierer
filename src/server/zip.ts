import { inflateRawSync } from "node:zlib";

/**
 * Minimal, dependency free ZIP reader (enough for 3MF files).
 * Supports stored + deflated entries and ZIP64 sizes/offsets.
 */

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const MAX_ENTRIES = 100_000;

export class InvalidZipError extends Error {}

function readUInt64(buf: Buffer, offset: number): number {
  const value = buf.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new InvalidZipError("ZIP value too large");
  }
  return Number(value);
}

function findEndOfCentralDirectory(buf: Buffer): number {
  // EOCD is 22 bytes + up to 65535 bytes comment.
  const minOffset = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIGNATURE) return i;
  }
  throw new InvalidZipError("Not a ZIP file");
}

export function listZipEntries(buf: Buffer): ZipEntry[] {
  if (buf.length < 22) throw new InvalidZipError("Not a ZIP file");
  const eocd = findEndOfCentralDirectory(buf);

  let entryCount = buf.readUInt16LE(eocd + 10);
  let centralDirSize = buf.readUInt32LE(eocd + 12);
  let centralDirOffset = buf.readUInt32LE(eocd + 16);

  if (
    entryCount === 0xffff ||
    centralDirSize === 0xffffffff ||
    centralDirOffset === 0xffffffff
  ) {
    const locator = eocd - 20;
    if (
      locator < 0 ||
      buf.readUInt32LE(locator) !== ZIP64_EOCD_LOCATOR_SIGNATURE
    ) {
      throw new InvalidZipError("Invalid ZIP64 locator");
    }
    const zip64Eocd = readUInt64(buf, locator + 8);
    if (
      zip64Eocd + 56 > buf.length ||
      buf.readUInt32LE(zip64Eocd) !== ZIP64_EOCD_SIGNATURE
    ) {
      throw new InvalidZipError("Invalid ZIP64 end of central directory");
    }
    entryCount = readUInt64(buf, zip64Eocd + 32);
    centralDirSize = readUInt64(buf, zip64Eocd + 40);
    centralDirOffset = readUInt64(buf, zip64Eocd + 48);
  }

  if (entryCount > MAX_ENTRIES)
    throw new InvalidZipError("Too many ZIP entries");
  if (centralDirOffset + centralDirSize > buf.length) {
    throw new InvalidZipError("Truncated ZIP file");
  }

  const entries: ZipEntry[] = [];
  let p = centralDirOffset;
  for (let i = 0; i < entryCount; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL_DIR_SIGNATURE) {
      throw new InvalidZipError("Corrupt central directory");
    }
    const method = buf.readUInt16LE(p + 10);
    let compressedSize = buf.readUInt32LE(p + 20);
    let uncompressedSize = buf.readUInt32LE(p + 24);
    const nameLength = buf.readUInt16LE(p + 28);
    const extraLength = buf.readUInt16LE(p + 30);
    const commentLength = buf.readUInt16LE(p + 32);
    let localHeaderOffset = buf.readUInt32LE(p + 42);
    const nameStart = p + 46;
    const extraStart = nameStart + nameLength;
    const end = extraStart + extraLength + commentLength;
    if (end > buf.length)
      throw new InvalidZipError("Corrupt central directory");
    const name = buf.toString("utf8", nameStart, extraStart);

    // ZIP64 extended information extra field
    let e = extraStart;
    while (e + 4 <= extraStart + extraLength) {
      const headerId = buf.readUInt16LE(e);
      const size = buf.readUInt16LE(e + 2);
      if (headerId === 0x0001) {
        let q = e + 4;
        if (uncompressedSize === 0xffffffff) {
          uncompressedSize = readUInt64(buf, q);
          q += 8;
        }
        if (compressedSize === 0xffffffff) {
          compressedSize = readUInt64(buf, q);
          q += 8;
        }
        if (localHeaderOffset === 0xffffffff) {
          localHeaderOffset = readUInt64(buf, q);
        }
      }
      e += 4 + size;
    }

    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    p = end;
  }
  return entries;
}

export function readZipEntry(
  buf: Buffer,
  entry: ZipEntry,
  maxUncompressedBytes: number,
): Buffer {
  const p = entry.localHeaderOffset;
  if (p + 30 > buf.length || buf.readUInt32LE(p) !== LOCAL_HEADER_SIGNATURE) {
    throw new InvalidZipError("Corrupt local header");
  }
  const nameLength = buf.readUInt16LE(p + 26);
  const extraLength = buf.readUInt16LE(p + 28);
  const dataStart = p + 30 + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) throw new InvalidZipError("Truncated ZIP entry");
  const data = buf.subarray(dataStart, dataEnd);

  if (entry.method === 0) {
    if (data.length > maxUncompressedBytes) {
      throw new InvalidZipError("ZIP entry too large");
    }
    return Buffer.from(data);
  }
  if (entry.method === 8) {
    // maxOutputLength protects against zip bombs regardless of the
    // (attacker controllable) size declared in the header.
    return inflateRawSync(data, { maxOutputLength: maxUncompressedBytes });
  }
  throw new InvalidZipError(
    `Unsupported ZIP compression method ${entry.method}`,
  );
}
