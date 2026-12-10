import assert from "node:assert/strict";
import { test } from "node:test";

process.env.ACCESS_PASSWORD = "correct horse";
const auth = await import("../src/server/auth");

test("session tokens verify and reject tampering / expiry", async () => {
  const now = Date.now();
  const token = await auth.createSessionToken(now);
  assert.equal(await auth.verifySessionToken(token, now), true);

  const [exp, sig] = token.split(".");
  assert.equal(
    await auth.verifySessionToken(`${Number(exp) + 1000}.${sig}`, now),
    false,
  );
  const flipped = sig[0] === "A" ? `B${sig.slice(1)}` : `A${sig.slice(1)}`;
  assert.equal(await auth.verifySessionToken(`${exp}.${flipped}`, now), false);
  assert.equal(await auth.verifySessionToken("", now), false);
  assert.equal(await auth.verifySessionToken("garbage", now), false);
  assert.equal(
    await auth.verifySessionToken(
      token,
      now + (auth.sessionTtlSeconds() + 1) * 1000,
    ),
    false,
  );
});

test("changing the password invalidates sessions", async () => {
  const token = await auth.createSessionToken();
  process.env.ACCESS_PASSWORD = "another password";
  try {
    assert.equal(await auth.verifySessionToken(token), false);
  } finally {
    process.env.ACCESS_PASSWORD = "correct horse";
  }
});

test("password check", async () => {
  assert.equal(await auth.checkPassword("correct horse"), true);
  assert.equal(await auth.checkPassword("correct hors"), false);
  assert.equal(await auth.checkPassword(""), false);
});

test("login rate limit blocks after repeated failures", () => {
  const ip = "203.0.113.7";
  for (let i = 0; i < 10; i++) {
    assert.equal(auth.isLoginBlocked(ip), false);
    auth.recordLoginFailure(ip);
  }
  assert.equal(auth.isLoginBlocked(ip), true);
  assert.equal(auth.isLoginBlocked(ip, Date.now() + 16 * 60 * 1000), false);
});

test("cookie parsing", () => {
  assert.equal(
    auth.readCookie("a=1; scheibierer_session=x.y; b=2", "scheibierer_session"),
    "x.y",
  );
  assert.equal(
    auth.readCookie("xscheibierer_session=1", "scheibierer_session"),
    null,
  );
});

test("certificate fingerprints compare regardless of format", async () => {
  const { normalizeFingerprint } = await import("../src/server/printer-upload");
  assert.equal(
    normalizeFingerprint("7b:35:b2:a5"),
    normalizeFingerprint("7B35B2A5"),
  );
  assert.notEqual(normalizeFingerprint("7B:35"), normalizeFingerprint("7B:36"));
});
