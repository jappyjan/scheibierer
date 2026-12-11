import { test } from "node:test";
import assert from "node:assert/strict";
import {
  InvalidZipError,
  listZipEntries,
  readZipEntry,
} from "../src/server/zip";
import { makeZip } from "./zip-fixture";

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
