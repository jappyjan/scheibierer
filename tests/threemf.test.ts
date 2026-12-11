import { test } from "node:test";
import assert from "node:assert/strict";
import { extract3mfMeshes } from "../src/server/threemf";
import { UnsafeInputError } from "../src/server/paths";
import { makeZip } from "./zip-fixture";

const NS = 'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"';
const PROD =
  'xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"';

// Unit cube (12 triangles).
const CUBE_MESH = `<mesh><vertices>
${[
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]
  .map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`)
  .join("")}
</vertices><triangles>
${[
  [0, 2, 1],
  [0, 3, 2],
  [4, 5, 6],
  [4, 6, 7],
  [0, 1, 5],
  [0, 5, 4],
  [1, 2, 6],
  [1, 6, 5],
  [2, 3, 7],
  [2, 7, 6],
  [3, 0, 4],
  [3, 4, 7],
]
  .map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`)
  .join("")}
</triangles></mesh>`;

function threeMf(files: Record<string, string>) {
  return makeZip(
    Object.fromEntries(
      Object.entries(files).map(([name, text]) => [name, Buffer.from(text)]),
    ),
  );
}

/** Returns [min, max] of all STL vertex coordinates per axis. */
function bounds(stl: Buffer) {
  const count = stl.readUInt32LE(80);
  assert.equal(stl.length, 84 + count * 50);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    for (let v = 0; v < 3; v++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = stl.readFloatLE(84 + i * 50 + 12 + v * 12 + axis * 4);
        min[axis] = Math.min(min[axis], value);
        max[axis] = Math.max(max[axis], value);
      }
    }
  }
  return { min, max };
}

test("plain 3MF: one STL per build item, transforms and units applied", () => {
  const archive = threeMf({
    "3D/3dmodel.model": `<?xml version="1.0"?>
<model unit="centimeter" ${NS}>
 <metadata name="Application">Anything 99.0</metadata>
 <resources><object id="1" type="model">${CUBE_MESH}</object></resources>
 <build>
  <item objectid="1"/>
  <item objectid="1" transform="2 0 0 0 1 0 0 0 1 5 0 0"/>
  <item objectid="1" printable="0"/>
 </build>
</model>`,
  });
  const meshes = extract3mfMeshes(archive);
  assert.equal(meshes.length, 2);
  assert.equal(meshes[0].triangles, 12);
  assert.deepEqual(bounds(meshes[0].stl), {
    min: [0, 0, 0],
    max: [10, 10, 10],
  });
  assert.deepEqual(bounds(meshes[1].stl), {
    min: [50, 0, 0],
    max: [70, 10, 10],
  });
});

test("Bambu/Orca project: components in other parts, non-model parts dropped, settings ignored", () => {
  const archive = threeMf({
    "_rels/.rels": `<Relationships><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`,
    "3D/3dmodel.model": `<model unit="millimeter" ${NS} ${PROD}>
 <resources>
  <object id="5" type="model"><components>
   <component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
   <component p:path="/3D/Objects/object_1.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 3 0 0"/>
   <component p:path="/3D/Objects/object_1.model" objectid="3" transform="1 0 0 0 1 0 0 0 1 100 0 0"/>
  </components></object>
 </resources>
 <build><item objectid="5" transform="1 0 0 0 1 0 0 0 1 10 20 0"/></build>
</model>`,
    "3D/Objects/object_1.model": `<model unit="millimeter" ${NS}><resources>
 <object id="1" type="model">${CUBE_MESH}</object>
 <object id="2" type="model">${CUBE_MESH}</object>
 <object id="3" type="model">${CUBE_MESH}</object>
</resources><build/></model>`,
    "Metadata/model_settings.config": `<config><object id="5">
 <part id="1" subtype="normal_part"/><part id="2" subtype="normal_part"/>
 <part id="3" subtype="support_blocker"/>
</object></config>`,
    "Metadata/project_settings.config": `{"raft_first_layer_expansion": "-1"}`,
  });
  const meshes = extract3mfMeshes(archive);
  assert.equal(meshes.length, 1);
  assert.equal(meshes[0].triangles, 24);
  assert.deepEqual(bounds(meshes[0].stl), {
    min: [10, 20, 0],
    max: [14, 21, 1],
  });
});

test("PrusaSlicer project: modifier triangle ranges dropped", () => {
  const archive = threeMf({
    "3D/3dmodel.model": `<model unit="millimeter" ${NS}><resources>
 <object id="1" type="model">${CUBE_MESH}</object>
</resources><build><item objectid="1"/></build></model>`,
    "Metadata/Slic3r_PE_model.config": `<config><object id="1">
 <volume firstid="0" lastid="5"><metadata type="volume" key="volume_type" value="ModelPart"/></volume>
 <volume firstid="6" lastid="11"><metadata type="volume" key="modifier" value="1"/></volume>
</object></config>`,
  });
  const meshes = extract3mfMeshes(archive);
  assert.equal(meshes[0].triangles, 6);
});

test("mirroring keeps triangles facing outwards", () => {
  const archive = threeMf({
    "3D/3dmodel.model": `<model ${NS}><resources>
 <object id="1">${CUBE_MESH}</object></resources>
 <build><item objectid="1" transform="-1 0 0 0 1 0 0 0 1 0 0 0"/></build></model>`,
  });
  const stl = extract3mfMeshes(archive)[0].stl;
  // First triangle (0,2,1) of the bottom face must still face down (-z).
  const p = (v: number) =>
    [0, 1, 2].map((axis) => stl.readFloatLE(84 + 12 + v * 12 + axis * 4));
  const [a, b, c] = [p(0), p(1), p(2)];
  const u = [b[0] - a[0], b[1] - a[1]];
  const w = [c[0] - a[0], c[1] - a[1]];
  assert.ok(u[0] * w[1] - u[1] * w[0] < 0);
});

test("rejects broken or hostile files", () => {
  assert.throws(
    () => extract3mfMeshes(Buffer.from("not a zip")),
    UnsafeInputError,
  );
  assert.throws(
    () =>
      extract3mfMeshes(
        threeMf({
          "3D/3dmodel.model": `<model ${NS}><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>`,
        }),
      ),
    UnsafeInputError,
  );
  assert.throws(
    () =>
      extract3mfMeshes(
        threeMf({
          "3D/3dmodel.model": `<model ${NS}><resources><object id="1"><components><component objectid="1"/></components></object></resources><build><item objectid="1"/></build></model>`,
        }),
      ),
    UnsafeInputError,
  );
  assert.throws(
    () =>
      extract3mfMeshes(
        threeMf({
          "3D/3dmodel.model": `<model ${NS}><resources><object id="1">${CUBE_MESH}</object></resources><build><item objectid="1" p:path="../../etc/passwd"/></build></model>`,
        }),
      ),
    UnsafeInputError,
  );
  assert.throws(
    () =>
      extract3mfMeshes(
        threeMf({
          "3D/3dmodel.model": `<model ${NS}><resources><object id="1">${CUBE_MESH}</object></resources><build><item objectid="1"/><item objectid="1"/></build></model>`,
        }),
        { maxTriangles: 20, maxModelBytes: 1e6 },
      ),
    UnsafeInputError,
  );
});

test("touching build items (inlays, assemblies) stay one object", () => {
  const archive = threeMf({
    "3D/3dmodel.model": `<model ${NS}><resources>
 <object id="1">${CUBE_MESH}</object></resources>
 <build>
  <item objectid="1" transform="10 0 0 0 10 0 0 0 10 0 0 0"/>
  <item objectid="1" transform="1 0 0 0 1 0 0 0 1 2 2 10"/>
  <item objectid="1" transform="1 0 0 0 1 0 0 0 1 40 0 0"/>
 </build></model>`,
  });
  const meshes = extract3mfMeshes(archive);
  assert.deepEqual(
    meshes.map((mesh) => mesh.triangles),
    [24, 12],
  );
  assert.deepEqual(bounds(meshes[0].stl), {
    min: [0, 0, 0],
    max: [10, 10, 11],
  });
});
