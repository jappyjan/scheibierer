import assert from "node:assert/strict";
import { test } from "node:test";

process.env.ALLOWED_ORIGINS = "https://slicer.example.org";
const { isAllowedOrigin, readLimitedFormData, HttpError } =
  await import("../src/server/http");

function req(headers: Record<string, string>) {
  return new Request("http://internal:3000/api/slice", {
    method: "POST",
    headers,
  });
}

test("origin check", () => {
  assert.equal(
    isAllowedOrigin(
      req({ host: "lab.local:3000", origin: "http://lab.local:3000" }),
    ),
    true,
  );
  assert.equal(
    isAllowedOrigin(
      req({ host: "lab.local:3000", origin: "http://evil.example" }),
    ),
    false,
  );
  assert.equal(
    isAllowedOrigin(req({ host: "lab.local:3000", origin: "null" })),
    false,
  );
  assert.equal(
    isAllowedOrigin(
      req({
        host: "internal:3000",
        "x-forwarded-host": "lab.example",
        origin: "https://lab.example",
      }),
    ),
    true,
  );
  assert.equal(
    isAllowedOrigin(
      req({ host: "internal:3000", origin: "https://slicer.example.org" }),
    ),
    true,
  );
  // Non-browser clients send no Origin header.
  assert.equal(isAllowedOrigin(req({ host: "lab.local:3000" })), true);
  assert.equal(
    isAllowedOrigin(
      req({ host: "lab.local:3000", "sec-fetch-site": "cross-site" }),
    ),
    false,
  );
});

function multipart(size: number, declareLength: boolean) {
  const form = new FormData();
  form.append("files", new Blob([new Uint8Array(size)]), "a.stl");
  const encoded = new Response(form);
  return encoded.arrayBuffer().then((body) => {
    const headers: Record<string, string> = {
      "content-type": encoded.headers.get("content-type")!,
    };
    if (declareLength) headers["content-length"] = String(body.byteLength);
    // Stream the body so no Content-Length is derived automatically.
    const stream = new Blob([body]).stream();
    return new Request("http://x/api/slice", {
      method: "POST",
      headers,
      body: stream,
      duplex: "half",
    } as RequestInit);
  });
}

test("form data size limit", async () => {
  const ok = await readLimitedFormData(await multipart(1000, true), 10_000);
  assert.equal((ok.get("files") as File).size, 1000);

  await assert.rejects(
    readLimitedFormData(await multipart(50_000, true), 10_000),
    (e) => e instanceof HttpError && e.status === 413,
  );
  // Without Content-Length the stream itself is cut off.
  await assert.rejects(
    readLimitedFormData(await multipart(50_000, false), 10_000),
    (e) => e instanceof HttpError && e.status === 413,
  );
});
