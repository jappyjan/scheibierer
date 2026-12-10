import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync, crc32 } from "node:zlib";
import {
  InvalidZipError,
  listZipEntries,
  readZipEntry,
} from "../src/server/zip";

function makeZip(files: Record<string, Buffer>) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = deflateRawSync(content);
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(content), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(content), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

test("lists and reads entries", () => {
  const zip = makeZip({
    "3D/3dmodel.model": Buffer.from("<model/>"),
    "Metadata/plate_1.gcode": Buffer.from("G1 X1\n".repeat(1000)),
  });
  const entries = listZipEntries(zip);
  assert.deepEqual(
    entries.map((e) => e.name),
    ["3D/3dmodel.model", "Metadata/plate_1.gcode"],
  );
  assert.equal(
    readZipEntry(zip, entries[1], 1e6).toString(),
    "G1 X1\n".repeat(1000),
  );
});

test("limits decompressed size (zip bombs)", () => {
  const zip = makeZip({ "bomb.txt": Buffer.alloc(10_000_000) });
  const [entry] = listZipEntries(zip);
  assert.throws(() => readZipEntry(zip, entry, 1000));
});

test("rejects garbage", () => {
  assert.throws(
    () => listZipEntries(Buffer.from("not a zip file at all, definitely")),
    InvalidZipError,
  );
});
