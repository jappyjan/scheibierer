import { test } from "node:test";
import assert from "node:assert/strict";
import {
  UnsafeInputError,
  assertSafeSegment,
  resolveInside,
  sanitizeFileName,
} from "../src/server/paths";

test("assertSafeSegment rejects traversal and separators", () => {
  for (const bad of [
    "..",
    ".",
    "",
    "a/b",
    "a\\b",
    "../etc",
    "x\u0000y",
    "a\nb",
    5,
    null,
  ]) {
    assert.throws(
      () => assertSafeSegment(bad, "x"),
      UnsafeInputError,
      String(bad),
    );
  }
  assert.equal(assertSafeSegment("Bambu Lab", "x"), "Bambu Lab");
  assert.equal(assertSafeSegment("A1 mini", "x"), "A1 mini");
});

test("resolveInside keeps paths inside the base directory", () => {
  assert.equal(resolveInside("/base", "a", "b.json"), "/base/a/b.json");
  assert.throws(
    () => resolveInside("/base", "../etc/passwd"),
    UnsafeInputError,
  );
  assert.throws(() => resolveInside("/base", "/etc/passwd"), UnsafeInputError);
  assert.throws(() => resolveInside("/base", "a/../../x"), UnsafeInputError);
  assert.throws(
    () => resolveInside("/base", "../base-evil/x"),
    UnsafeInputError,
  );
});

test("sanitizeFileName produces printer safe names", () => {
  assert.equal(
    sanitizeFileName("../../evil name;rm -rf.stl"),
    "evil_name_rm_-rf.stl",
  );
  assert.equal(sanitizeFileName("$(reboot)"), "reboot");
  assert.equal(sanitizeFileName("..."), "model");
  assert.equal(sanitizeFileName("Grüße"), "Gru_e");
  assert.ok(sanitizeFileName("a".repeat(500)).length <= 60);
});
