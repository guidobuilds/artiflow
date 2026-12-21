import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import OriginWebSocket from "ws";
import * as Y from "yjs";
import { Awareness, encodeAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";

import {
  COLLAB_CLOSE_FORBIDDEN,
  COLLAB_CLOSE_NOT_FOUND,
  COLLAB_CLOSE_UNAUTHORIZED,
  attachCollabServer,
  documentAuthorizer,
  type CollabAuthorization,
} from "../apps/api/src/collab/socket.ts";
import type { Room, Rooms } from "../apps/api/src/collab/rooms.ts";

const authorizerCase = async (input: {
  session: string | null;
  row: { access: string; kind: string } | null;
}): Promise<CollabAuthorization> => {
  const authorizer = documentAuthorizer({
    sessionUserId: async () => input.session,
    documentAccess: async () => input.row,
  });
  return authorizer({ headers: new Headers(), artifactId: "artifact-1" });
};

test("collab authorizer maps missing session, missing doc, reader/non-doc and editor grants", async () => {
  assert.deepEqual(await authorizerCase({ session: null, row: { access: "owner", kind: "doc" } }), {
    ok: false,
    code: COLLAB_CLOSE_UNAUTHORIZED,
    reason: "unauthorized",
  });
  assert.deepEqual(await authorizerCase({ session: "user-1", row: null }), {
    ok: false,
    code: COLLAB_CLOSE_NOT_FOUND,
    reason: "not_found",
  });
  assert.deepEqual(await authorizerCase({ session: "user-1", row: { access: "reader", kind: "doc" } }), {
    ok: false,
    code: COLLAB_CLOSE_FORBIDDEN,
    reason: "forbidden",
  });
  assert.deepEqual(await authorizerCase({ session: "user-1", row: { access: "commenter", kind: "doc" } }), {
    ok: false,
    code: COLLAB_CLOSE_FORBIDDEN,
    reason: "forbidden",
  });
  assert.deepEqual(await authorizerCase({ session: "user-1", row: { access: "owner", kind: "markdown" } }), {
    ok: false,
    code: COLLAB_CLOSE_FORBIDDEN,
    reason: "not_a_document",
  });
  assert.deepEqual(await authorizerCase({ session: "user-1", row: { access: "editor", kind: "doc" } }), {
    ok: true,
    userId: "user-1",
  });
});

const waitForEvent = <T>(
  target: { on: (event: string, listener: (...args: unknown[]) => void) => unknown },
  event: string,
  timeoutMs = 5_000,
): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), timeoutMs);
    timer.unref?.();
    target.on(event, (...args: unknown[]) => {
      clearTimeout(timer);
      resolve(args[0] as T);
    });
  });

const closeEventOf = (socket: OriginWebSocket): Promise<{ code: number; reason: string }> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out waiting for close")), 5_000);
    timer.unref?.();
    socket.on("close", (code: number, reason: Buffer) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString() });
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

const fakeRoom = () => {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  const room = {
    artifactId: "artifact-1",
    tabId: "main",
    doc,
    awareness,
    clients: new Set(),
    authorId: "",
    closing: false,
    docState: {
      authority: null,
      state: { state: { kind: "doc" }, seq: 0, digest: "d" },
      processing: Promise.resolve(),
    },
  } as unknown as Room;
  awareness.on("update", (changed: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    const clientIds = [...changed.added, ...changed.updated, ...changed.removed];
    if (clientIds.length === 0) return;
    const update = encodeAwarenessUpdate(awareness, clientIds);
    for (const connection of room.clients as Set<{
      sendAwareness: (value: Uint8Array) => void;
    }>) {
      if (connection !== origin) connection.sendAwareness(update);
    }
  });
  const rooms: Rooms = {
    join: async ({ connection }) => {
      (room.clients as Set<unknown>).add(connection);
      return { ok: true, room };
    },
    leave: async ({ connection }) => {
      (room.clients as Set<unknown>).delete(connection);
    },
    invalidate: async () => ({ status: "absent" }),
    invalidateArtifact: async () => undefined,
    broadcastArtifactTitle: () => undefined,
    room: () => undefined,
    size: () => 1,
    closeAll: async () => undefined,
    applyExternalDoc: async () => ({}) as never,
    receiveDocMessage: async () => null,
  };
  return { room, rooms };
};

const startServer = async () => {
  const { room, rooms } = fakeRoom();
  const artifactId = randomUUID();
  let authorization: CollabAuthorization = { ok: true, userId: "user-1" };
  const server = createServer((_request, response) => {
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  const collab = attachCollabServer({
    server,
    rooms,
    authorize: async () => authorization,
    allowedOrigin: origin,
    reauthorizeMs: 60_000,
  });
  const close = async () => {
    await collab.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    removeAwarenessStates(room.awareness, [...room.awareness.getStates().keys()], null);
    room.doc.destroy();
  };
  const connect = () =>
    new OriginWebSocket(`ws://127.0.0.1:${port}/api/collab/${artifactId}`, {
      headers: { origin, "x-test-user": "user-1" },
    });
  return {
    artifactId,
    collab,
    close,
    connect,
    setAuthorization: (next: CollabAuthorization) => {
      authorization = next;
    },
    room,
  };
};

test("collab socket refuses unauthorized, forbidden and missing documents with typed close codes", async () => {
  const harness = await startServer();
  try {
    for (const [authorization, code] of [
      [{ ok: false, code: COLLAB_CLOSE_UNAUTHORIZED, reason: "unauthorized" }, COLLAB_CLOSE_UNAUTHORIZED],
      [{ ok: false, code: COLLAB_CLOSE_FORBIDDEN, reason: "forbidden" }, COLLAB_CLOSE_FORBIDDEN],
      [{ ok: false, code: COLLAB_CLOSE_NOT_FOUND, reason: "not_found" }, COLLAB_CLOSE_NOT_FOUND],
    ] as const) {
      harness.setAuthorization(authorization);
      const socket = harness.connect();
      const closed = await closeEventOf(socket);
      assert.equal(closed.code, code);
      assert.equal(closed.reason, authorization.reason);
    }
  } finally {
    await harness.close();
  }
});

test("collab socket reauthorization and periodic identity checks revoke a live editor", async () => {
  const harness = await startServer();
  try {
    const socket = harness.connect();
    await waitForEvent(socket, "open");
    await new Promise((resolve) => setTimeout(resolve, 30));
    harness.setAuthorization({ ok: false, code: COLLAB_CLOSE_FORBIDDEN, reason: "forbidden" });
    harness.collab.reauthorize({ artifactId: harness.artifactId, userId: "user-1" });
    const closed = await closeEventOf(socket);
    assert.equal(closed.code, COLLAB_CLOSE_FORBIDDEN);
    assert.equal(closed.reason, "forbidden");
    harness.setAuthorization({ ok: true, userId: "user-1" });
    const replaced = harness.connect();
    await waitForEvent(replaced, "open");
    await new Promise((resolve) => setTimeout(resolve, 30));
    harness.setAuthorization({ ok: true, userId: "user-2" });
    harness.collab.reauthorize({ artifactId: harness.artifactId, userId: "user-1" });
    const identityClose = await closeEventOf(replaced);
    assert.equal(identityClose.code, COLLAB_CLOSE_UNAUTHORIZED);
    assert.equal(identityClose.reason, "unauthorized");
  } finally {
    await harness.close();
  }
});

test("collab socket forwards awareness between connected editors", async () => {
  const harness = await startServer();
  try {
    const first = harness.connect();
    const second = harness.connect();
    await Promise.all([waitForEvent(first, "open"), waitForEvent(second, "open")]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const remote = new Y.Doc();
    const remoteAwareness = new Awareness(remote);
    remoteAwareness.setLocalStateField("user", { id: "user-2", name: "Remote", color: "#111" });
    const update = encodeAwarenessUpdate(remoteAwareness, [remote.clientID]);
    const writeVarUint = (value: number): number[] => {
      const bytes: number[] = [];
      let rest = value;
      while (rest >= 0x80) {
        bytes.push((rest & 0x7f) | 0x80);
        rest >>>= 7;
      }
      bytes.push(rest);
      return bytes;
    };
    const readVarUint = (bytes: Uint8Array, cursor: { index: number }): number => {
      let result = 0;
      let shift = 0;
      for (;;) {
        const byte = bytes[cursor.index++];
        assert.notEqual(byte, undefined);
        result |= ((byte as number) & 0x7f) << shift;
        if (((byte as number) & 0x80) === 0) return result;
        shift += 7;
      }
    };
    const frame = new Uint8Array([...writeVarUint(1), ...writeVarUint(update.length), ...update]);
    const received = new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no awareness forwarded")), 5_000);
      timer.unref?.();
      second.on("message", (data: unknown) => {
        const bytes = new Uint8Array(data as ArrayBuffer);
        const cursor = { index: 0 };
        if (readVarUint(bytes, cursor) !== 1) return;
        const length = readVarUint(bytes, cursor);
        clearTimeout(timer);
        resolve(bytes.slice(cursor.index, cursor.index + length));
      });
    });
    first.send(Buffer.from(frame), { binary: true });
    const forwarded = await received;
    assert.equal(forwarded.length > 0, true);
    assert.equal(harness.room.awareness.getStates().size >= 1, true);
    const firstClosed = closeEventOf(first);
    const secondClosed = closeEventOf(second);
    first.close();
    second.close();
    await Promise.all([firstClosed, secondClosed]);
    removeAwarenessStates(remoteAwareness, [remote.clientID], null);
    remote.destroy();
  } finally {
    await harness.close();
  }
});
