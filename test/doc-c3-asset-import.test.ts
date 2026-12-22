import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { fetchRemoteRaster, safeImageImportUrl } from "../apps/api/src/adapters/http/asset-import.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

const withServer = async (handler: http.RequestListener): Promise<{ origin: string; close: () => Promise<void> }> => {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

test("remote image URLs require safe schemes, no credentials and reject private hosts", () => {
  const publicOrigin = "https://artiflow.example";
  assert.equal(
    safeImageImportUrl("https://images.example/a.png", publicOrigin)?.toString(),
    "https://images.example/a.png",
  );
  assert.equal(safeImageImportUrl("http://images.example/a.png", publicOrigin), null, "external http is refused");
  assert.equal(safeImageImportUrl("javascript:alert(1)", publicOrigin), null);
  assert.equal(safeImageImportUrl("file:///etc/passwd", publicOrigin), null);
  assert.equal(safeImageImportUrl("https://user:pass@images.example/a.png", publicOrigin), null);
  assert.equal(safeImageImportUrl("https://127.0.0.1/a.png", publicOrigin), null);
  assert.equal(safeImageImportUrl("https://10.0.0.5/a.png", publicOrigin), null);
  assert.equal(safeImageImportUrl("https://[::1]/a.png", publicOrigin), null);
  assert.equal(safeImageImportUrl("https://localhost/a.png", publicOrigin), null);
  assert.equal(safeImageImportUrl("/artifact/x/asset/y", publicOrigin), null);
  assert.equal(safeImageImportUrl(`${publicOrigin}/artifact/x/asset/y`, publicOrigin)?.pathname, "/artifact/x/asset/y");
});

test("remote raster import enforces content type, cap and timeout against a same-origin server", async () => {
  const server = await withServer((req, res) => {
    if (req.url === "/ok.png") {
      res.writeHead(200, { "content-type": "image/png", "content-length": String(PNG.length) });
      res.end(PNG);
      return;
    }
    if (req.url === "/huge.png") {
      res.writeHead(200, { "content-type": "image/png", "content-length": "99999999" });
      res.end(PNG);
      return;
    }
    if (req.url === "/vector.svg") {
      res.writeHead(200, { "content-type": "image/svg+xml" });
      res.end("<svg/>");
      return;
    }
    if (req.url === "/redirect.png") {
      res.writeHead(302, { location: "/ok.png" });
      res.end();
      return;
    }
    res.writeHead(404).end();
  });
  try {
    const origin = server.origin;
    const ok = await fetchRemoteRaster(new URL(`${origin}/ok.png`), { publicOrigin: origin });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.contentType, "image/png");
      assert.deepEqual([...ok.bytes], [...PNG]);
    }
    const redirect = await fetchRemoteRaster(new URL(`${origin}/redirect.png`), { publicOrigin: origin });
    assert.equal(redirect.ok, true);
    if (redirect.ok) assert.equal(redirect.finalUrl, `${origin}/ok.png`);
    const wrongType = await fetchRemoteRaster(new URL(`${origin}/vector.svg`), { publicOrigin: origin });
    assert.equal(wrongType.ok, false);
    if (!wrongType.ok) assert.equal(wrongType.code, "unsupported_content_type");
    const tooLarge = await fetchRemoteRaster(new URL(`${origin}/huge.png`), { publicOrigin: origin });
    assert.equal(tooLarge.ok, false);
    if (!tooLarge.ok) assert.equal(tooLarge.code, "too_large");
    const timeout = await fetchRemoteRaster(new URL(`${origin}/slow.png`), {
      publicOrigin: origin,
      timeoutMs: 10,
      fetchImpl: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    });
    assert.equal(timeout.ok, false);
    if (!timeout.ok) assert.equal(timeout.code, "timeout");
  } finally {
    await server.close();
  }
});
