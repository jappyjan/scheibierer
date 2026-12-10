import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";

const { buildFullConfig } = await import("../src/server/slicer");

test("Klipper profile resolves through the bundled Orca Custom presets", async () => {
  const machine = await buildFullConfig(
    "machine",
    resolve("base-configs/orca-custom/machine/MyKlipper 0.4 nozzle.json"),
  );
  assert.equal(machine.inherits, undefined);
  assert.equal(machine.gcode_flavor, "klipper");
  // fdm_machine_common exists in both vendors; the Custom one must be used.
  assert.equal(machine.extruder_clearance_height_to_rod, "36");
  assert.equal(machine.default_print_profile, "0.20mm Standard @MyKlipper");
});

test("child values replace parent arrays instead of merging element-wise", async () => {
  const filament = await buildFullConfig(
    "filament",
    resolve("base-configs/orca-custom/filament/My Generic PLA.json"),
    { nozzle_temperature: ["205"] },
  );
  assert.deepEqual(filament.nozzle_temperature, ["205"]);
});

test("Bambu chains still resolve from original-bbl-configs", async () => {
  const machine = await buildFullConfig(
    "machine",
    resolve("original-bbl-configs/machine/Bambu Lab A1 mini 0.4 nozzle.json"),
  );
  assert.equal(machine.inherits, undefined);
  assert.match(String(machine.machine_start_gcode), /M1002|G28/);
});
