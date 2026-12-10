import { test } from "node:test";
import assert from "node:assert/strict";
import { parseGcodePreview } from "../src/lib/gcode-parser";
import { decodePreview, encodePreview } from "../src/lib/preview-format";

const SAMPLE = `; HEADER_BLOCK_START
; model printing time: 1m 2s; total estimated time: 3m 4s
; total layer number: 2
; HEADER_BLOCK_END
G90
M83
G1 Z0.2 F600
G1 X0 Y0
; FEATURE: Outer wall
G1 X10 Y0 E1
G1 X10 Y10 E1
; FEATURE: Support
G1 X0 Y10 E1
G1 X0 Y20 F3000
G1 Z0.4
; FEATURE: Outer wall
G1 X10 Y20 E0.5
G1 X10 Y30 E-0.8
G2 X20 Y30 I5 J0 E1
; filament used [g] = 1.23
`;

test("parses features, layers, arcs and stats", () => {
  const preview = parseGcodePreview(SAMPLE, { maxSegments: 100000 });
  const { header, features } = preview;
  assert.deepEqual(header.layerZ, [0.2, 0.4]);
  assert.equal(header.stats.printTime, "3m 4s");
  assert.equal(header.stats.filamentGrams, 1.23);
  assert.equal(header.stats.layerCount, 2);

  const outer = features.find((f) => f.name === "Outer wall")!;
  const support = features.find((f) => f.name === "Support")!;
  assert.equal(support.segmentCount, 1);
  assert.deepEqual(support.layerEnds, [1, 1]);
  // 2 lines in layer 0, 1 line + arc (>= 2 segments) in layer 1; retraction skipped
  assert.equal(outer.layerEnds[0], 2);
  assert.ok(outer.segmentCount >= 5);
  assert.equal(header.simplified, false);
});

test("respects the segment budget", () => {
  let gcode = "G90\nM83\nG1 Z0.2\n; FEATURE: Sparse infill\n";
  for (let i = 0; i < 50000; i++)
    gcode += `G1 X${(i % 100) * 0.1} Y${Math.floor(i / 100) * 0.1} E0.01\n`;
  const preview = parseGcodePreview(gcode, { maxSegments: 5000 });
  const total = preview.features.reduce((sum, f) => sum + f.segmentCount, 0);
  assert.ok(total <= 5000, `got ${total}`);
  assert.equal(preview.header.simplified, true);
});

test("binary format round trips", () => {
  const preview = parseGcodePreview(SAMPLE, {
    maxSegments: 100000,
    bed: [
      [0, 0],
      [180, 0],
      [180, 180],
    ],
  });
  const bytes = encodePreview(preview);
  const decoded = decodePreview(
    bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer,
  );
  assert.deepEqual(decoded.header.bed, [
    [0, 0],
    [180, 0],
    [180, 180],
  ]);
  for (const [i, feature] of preview.features.entries()) {
    assert.deepEqual(
      Array.from(decoded.features[i].positions),
      Array.from(feature.positions),
    );
  }
  assert.throws(() => decodePreview(new ArrayBuffer(4)));
});
