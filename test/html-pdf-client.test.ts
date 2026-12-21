import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import test from "node:test";

import {
  encodePrintFrame,
  PRINT_FRAME_ERROR,
  PRINT_FRAME_PDF,
  PRINT_FRAME_REQUEST,
  PRINT_PROTOCOL_HEADER_BYTES,
} from "../apps/api/src/adapters/print/contract.ts";
import { createPrintClient, HtmlPdfError } from "../apps/api/src/adapters/print/client.ts";

type FakeServer = {
  readonly socketPath: string;
  readonly close: () => Promise<void>;
};

const startServer = async (onRequest: (socket: net.Socket, body: Buffer) => void): Promise<FakeServer> => {
  const directory = mkdtempSync(join("/tmp", "artiflow-print-"));
  const socketPath = join(directory, "print.sock");
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    let buffer: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      if (buffer.length < PRINT_PROTOCOL_HEADER_BYTES) return;
      const type = buffer.readUInt8(0);
      const length = buffer.readUInt32BE(1);
      if (type !== PRINT_FRAME_REQUEST) return;
      if (buffer.length < PRINT_PROTOCOL_HEADER_BYTES + length) return;
      const body = buffer.subarray(PRINT_PROTOCOL_HEADER_BYTES, PRINT_PROTOCOL_HEADER_BYTES + length);
      onRequest(socket, Buffer.from(body));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
  return {
    socketPath,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    },
  };
};

const expectCode = async (promise: Promise<unknown>, code: string): Promise<void> => {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof HtmlPdfError, `expected HtmlPdfError, got ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
};

test("sends a request frame and returns the PDF frame", async () => {
  let received = "";
  const server = await startServer((socket, body) => {
    received = body.toString("utf8");
    const pdf = Buffer.from("%PDF-1.7 fake", "latin1");
    socket.end(encodePrintFrame(PRINT_FRAME_PDF, pdf));
  });
  const client = createPrintClient({ socketPath: server.socketPath, timeoutMs: 2_000 });
  try {
    const result = await client.print("<p>hola</p>");
    assert.equal(received, "<p>hola</p>");
    assert.equal(Buffer.from(result.pdf).toString("latin1"), "%PDF-1.7 fake");
    assert.ok(result.durationMs >= 0);
    assert.deepEqual(client.stats(), { active: 0, queued: 0, closed: false });
    await client.close();
    assert.equal(client.stats().closed, true);
    await expectCode(client.print("<p>otra</p>"), "closed");
  } finally {
    await client.close();
    await server.close();
  }
});

test("maps error frames to HtmlPdfError codes and details", async () => {
  const server = await startServer((socket) => {
    const body = Buffer.from(JSON.stringify({ code: "unsafe_content", detail: "script is not allowed" }), "utf8");
    socket.end(encodePrintFrame(PRINT_FRAME_ERROR, body));
  });
  const client = createPrintClient({ socketPath: server.socketPath, timeoutMs: 2_000 });
  try {
    await assert.rejects(client.print("<p>x</p>"), (error: unknown) => {
      assert.ok(error instanceof HtmlPdfError);
      assert.equal(error.code, "unsafe_content");
      assert.equal(error.detail, "script is not allowed");
      return true;
    });
    assert.equal(client.stats().active, 0);
  } finally {
    await client.close();
    await server.close();
  }
});

test("rejects malformed error frames and unexpected frame types", async () => {
  for (const body of [Buffer.from("not json", "utf8"), Buffer.from(JSON.stringify({ code: "bogus" }), "utf8")]) {
    const server = await startServer((socket) => {
      socket.end(encodePrintFrame(PRINT_FRAME_ERROR, body));
    });
    const client = createPrintClient({ socketPath: server.socketPath, timeoutMs: 2_000 });
    try {
      await expectCode(client.print("<p>x</p>"), "unavailable");
    } finally {
      await client.close();
      await server.close();
    }
  }
  const server = await startServer((socket) => {
    socket.end(encodePrintFrame(9, Buffer.from("x")));
  });
  const client = createPrintClient({ socketPath: server.socketPath, timeoutMs: 2_000 });
  try {
    await expectCode(client.print("<p>x</p>"), "unavailable");
  } finally {
    await client.close();
    await server.close();
  }
});

test("refuses responses over the configured size without buffering them", async () => {
  const server = await startServer((socket) => {
    const header = Buffer.alloc(PRINT_PROTOCOL_HEADER_BYTES);
    header.writeUInt8(PRINT_FRAME_PDF, 0);
    header.writeUInt32BE(1024, 1);
    socket.end(header);
  });
  const client = createPrintClient({
    socketPath: server.socketPath,
    timeoutMs: 2_000,
    maxResponseBytes: 512,
  });
  try {
    await expectCode(client.print("<p>x</p>"), "output_too_large");
  } finally {
    await client.close();
    await server.close();
  }
});

test("times out a silent server and bounds input before connecting", async () => {
  const server = await startServer(() => undefined);
  const timeoutClient = createPrintClient({ socketPath: server.socketPath, timeoutMs: 100 });
  try {
    await expectCode(timeoutClient.print("<p>x</p>"), "timeout");
    assert.equal(timeoutClient.stats().active, 0);
  } finally {
    await timeoutClient.close();
  }
  const smallClient = createPrintClient({
    socketPath: server.socketPath,
    timeoutMs: 2_000,
    maxHtmlBytes: 80,
  });
  try {
    await expectCode(smallClient.print(`<p>${"x".repeat(200)}</p>`), "input_too_large");
  } finally {
    await smallClient.close();
    await server.close();
  }
});

test("reports an unavailable service when the socket is missing or closed early", async () => {
  const directory = mkdtempSync(join("/tmp", "artiflow-print-"));
  const missing = createPrintClient({ socketPath: join(directory, "missing.sock"), timeoutMs: 1_000 });
  try {
    await expectCode(missing.print("<p>x</p>"), "unavailable");
  } finally {
    await missing.close();
    rmSync(directory, { recursive: true, force: true });
  }
  const server = await startServer((socket) => {
    socket.end();
  });
  const client = createPrintClient({ socketPath: server.socketPath, timeoutMs: 2_000 });
  try {
    await expectCode(client.print("<p>x</p>"), "unavailable");
  } finally {
    await client.close();
    await server.close();
  }
});

test("reads the socket path from ARTIFLOW_PRINT_SOCKET and validates options", async () => {
  const server = await startServer((socket) => {
    socket.end(encodePrintFrame(PRINT_FRAME_PDF, Buffer.from("%PDF", "latin1")));
  });
  const previous = process.env.ARTIFLOW_PRINT_SOCKET;
  process.env.ARTIFLOW_PRINT_SOCKET = server.socketPath;
  const client = createPrintClient({ timeoutMs: 2_000 });
  try {
    const result = await client.print("<p>x</p>");
    assert.equal(Buffer.from(result.pdf).toString("latin1"), "%PDF");
  } finally {
    if (previous === undefined) delete process.env.ARTIFLOW_PRINT_SOCKET;
    else process.env.ARTIFLOW_PRINT_SOCKET = previous;
    await client.close();
    await server.close();
  }
  assert.throws(
    () => createPrintClient({ socketPath: "   " }),
    (error: unknown) => error instanceof HtmlPdfError && error.code === "invalid_options",
  );
  assert.throws(
    () => createPrintClient({ maxHtmlBytes: 0 }),
    (error: unknown) => error instanceof HtmlPdfError && error.code === "invalid_options",
  );
  assert.throws(
    () => createPrintClient({ timeoutMs: 1.5 }),
    (error: unknown) => error instanceof HtmlPdfError && error.code === "invalid_options",
  );
});

test("close waits for an active request to finish", async () => {
  let release: (() => void) | undefined;
  const server = await startServer((socket) => {
    release = () => socket.end(encodePrintFrame(PRINT_FRAME_PDF, Buffer.from("%PDF", "latin1")));
  });
  const client = createPrintClient({ socketPath: server.socketPath, timeoutMs: 2_000 });
  try {
    const pending = client.print("<p>x</p>");
    while (release === undefined) await new Promise((resolve) => setTimeout(resolve, 5));
    let closed = false;
    const closing = client.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(closed, false);
    release();
    const result = await pending;
    assert.equal(Buffer.from(result.pdf).toString("latin1"), "%PDF");
    await closing;
    assert.equal(closed, true);
  } finally {
    await client.close();
    await server.close();
  }
});
