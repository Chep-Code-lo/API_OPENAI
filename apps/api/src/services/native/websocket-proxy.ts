import WebSocket from "ws";
import { prisma } from "@nexus/database";
import { accountEligible } from "../inference-router.js";
import type { FastifyRequest } from "fastify";
import { approvedBaseUrl, upstreamHeaders } from "./authentication-manager.js";
import type { NativeCredential } from "./provider-manager.js";
import { handoff, hasContinuation, sessionBindings } from './affinity.js';
import type { NativeResponsesProxy } from "./responses-proxy.js";

export function nativeWebSocket(
  client: WebSocket,
  request: FastifyRequest,
  key: NativeCredential,
  proxy: NativeResponsesProxy,
) {
  let upstream: WebSocket | undefined;
  let acquired = false;
  let accountId: string | undefined;
  let finished = false;
  const controller = new AbortController();
  const untrack = proxy.queue.track(controller);
  controller.signal.addEventListener(
    "abort",
    () => fail("Gateway is shutting down.", 1012),
    { once: true },
  );
  let bufferedBytes = 0;
  let pendingInputBytes = 0;
  let pendingOutputBytes = 0;
  let provenanceEstablished = !key.automatic || Boolean(key.pinnedAccountId);
  let wakeFirstFrame: () => void = () => {};
  const firstFrame = new Promise<void>(resolve => { wakeFirstFrame = resolve; });
  const firstFrameTimeout = setTimeout(() => fail('WebSocket did not send a request in time.', 1008), 60_000);
  firstFrameTimeout.unref();
  let claimed = false;
  const lifetime = setTimeout(
    () =>
      fail(
        "WebSocket maximum lifetime reached; reconnect with the same session.",
      ),
    60 * 60_000,
  );
  lifetime.unref();
  const pending: Array<{ data: Buffer; binary: boolean }> = [];
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(lifetime);
    clearTimeout(firstFrameTimeout);
    wakeFirstFrame();
    untrack();
    if (upstream?.readyState === WebSocket.CONNECTING) upstream.terminate();
    else upstream?.close();
    if (acquired) {
      proxy.queue.releaseUserSlot(key.ownerId);
      acquired = false;
    }
    pending.length = 0;
  };
  const fail = (message: string, code = 1011) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(
        JSON.stringify({
          type: "error",
          error: { type: "gateway_error", message },
        }),
      );
      client.close(code);
    }
    finish();
  };
  client.on("close", finish);
  client.on("error", finish);
  let inputChain = Promise.resolve();
  let outputChain = Promise.resolve();
  const forward = (data: Buffer, binary: boolean) => {
    pendingInputBytes += data.length;
    if (pendingInputBytes > proxy.config.NATIVE_BODY_LIMIT_BYTES) {
      fail("WebSocket input queue limit exceeded.", 1013);
      return;
    }
    inputChain = inputChain
      .then(async () => {
        if (
          finished ||
          !upstream ||
          upstream.readyState !== WebSocket.OPEN ||
          !accountId
        )
          return;
        const authorized = await prisma.apiKey.findFirst({
          where: {
            id: key.id,
            ownerId: key.ownerId,
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
            owner: { isActive: true },
            allowedAccounts: { some: { accountId } },
          },
          select: { id: true },
        });
        const account = await prisma.codexAccount.findFirst({
          where: {
            id: accountId,
            ownerId: key.ownerId,
            nativeProvider: { disabled: false },
          },
        });
        if (!authorized || !account || !accountEligible(account)) {
          fail(
            "WebSocket credentials, quota or account access unavailable.",
            1008,
          );
          return;
        }
        if (binary) {
          fail('Responses WebSocket requires JSON text frames.', 1008);
          return;
        }
        {
          let message: Record<string, unknown>;
          try {
            message = JSON.parse(data.toString());
          } catch {
            fail("Invalid WebSocket JSON.", 1008);
            return;
          }
          const original = await proxy.providers.resolve(key, message, request.headers);
          if ((original.accountId && original.accountId !== accountId) ||
            [...original.kinds].some(kind => kind.startsWith('bridge-')) ||
            (typeof message.previous_response_id === 'string' && !original.kinds.has('response'))) {
            fail(`WebSocket continuation belongs to a different or unknown original session. ${handoff}`, 1008);
            return;
          }
          if (!provenanceEstablished && !original.accountId && hasContinuation(message)) {
            fail(
              "Opaque state requires the original explicit account or verified session.",
              1008,
            );
            return;
          }
          if (!claimed) {
            await proxy.sessions.bindSession(key.id, accountId, sessionBindings(request.headers));
            claimed = true;
          }
        }
        if (upstream.bufferedAmount > proxy.config.NATIVE_BODY_LIMIT_BYTES) {
          fail("Upstream backpressure limit exceeded.", 1013);
          return;
        }
        upstream.send(data, { binary });
      })
      .catch(() => fail(`WebSocket session authorization failed. ${handoff}`, 1008))
      .finally(() => {
        pendingInputBytes -= data.length;
      });
  };
  // Attach handlers synchronously, before async credential/session lookups.
  client.on("message", (data, binary) => {
    const buffer = Buffer.isBuffer(data)
      ? data
      : Array.isArray(data)
        ? Buffer.concat(data)
        : Buffer.from(data);
    if (!upstream || upstream.readyState === WebSocket.CONNECTING) {
      bufferedBytes += buffer.length;
      if (bufferedBytes > proxy.config.NATIVE_BODY_LIMIT_BYTES) {
        fail("WebSocket handshake buffer limit exceeded.", 1009);
        return;
      }
      pending.push({ data: buffer, binary });
      clearTimeout(firstFrameTimeout);
      wakeFirstFrame();
    } else forward(buffer, binary);
  });
  void (async () => {
    await firstFrame;
    if (finished) return;
    const first = pending[0];
    if (!first || first.binary) { fail('Responses WebSocket requires JSON text frames.', 1008); return; }
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(first.data.toString());
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid request');
    } catch { fail('Invalid WebSocket JSON.', 1008); return; }
    const original = await proxy.providers.resolve(key, body, request.headers);
    if ([...original.kinds].some(kind => kind.startsWith('bridge-'))) {
      fail(`This conversation started on the App Server Bridge. ${handoff}`, 1008);
      return;
    }
    provenanceEstablished ||= Boolean(original.accountId);
    const provider = await proxy.providers.select(
      key,
      body,
      request.headers,
      original,
      false,
    );
    if (!provider) {
      fail("WebSocket requires a native Responses provider.", 1008);
      return;
    }
    if (finished) return;
    accountId = provider.accountId;
    const url = new URL(
      "responses",
      approvedBaseUrl(provider.baseUrl, proxy.config),
    );
    if (request.url.includes("?"))
      url.search = request.url.slice(request.url.indexOf("?"));
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    proxy.queue.acquireUserSlot(key.ownerId);
    acquired = true;
    const headers = Object.fromEntries(
      upstreamHeaders(request.headers, provider.encryptedApiKey, proxy.config),
    );
    delete headers["accept-encoding"];
    upstream = new WebSocket(url, {
      headers,
      maxPayload: proxy.config.NATIVE_BODY_LIMIT_BYTES,
      perMessageDeflate: false,
      handshakeTimeout: 15000,
    });
    upstream.on("error", () =>
      fail(
        "Native upstream WebSocket connection failed. No account switch was performed.",
      ),
    );
    upstream.on("unexpected-response", (_req, response) => {
      response.resume();
      fail(
        `Native upstream refused WebSocket handshake (${response.statusCode ?? 502}).`,
      );
    });
    upstream.on("close", (code) => {
      if (client.readyState === WebSocket.OPEN)
        client.close(
          [1000, 1001, 1008, 1009, 1011, 1012, 1013].includes(code)
            ? code
            : 1011,
        );
      finish();
    });
    upstream.on("open", () => {
      for (const item of pending.splice(0)) forward(item.data, item.binary);
      bufferedBytes = 0;
    });
    upstream.on("message", (data, binary) => {
      const size = Buffer.isBuffer(data)
        ? data.length
        : Array.isArray(data)
          ? data.reduce((total, chunk) => total + chunk.length, 0)
          : data.byteLength;
      pendingOutputBytes += size;
      if (pendingOutputBytes > proxy.config.NATIVE_BODY_LIMIT_BYTES) {
        fail("WebSocket output queue limit exceeded.", 1013);
        return;
      }
      outputChain = outputChain
        .then(async () => {
          if (finished || client.readyState !== WebSocket.OPEN) return;
          if (!binary) {
            let parsed;
            try {
              parsed = JSON.parse(data.toString());
            } catch {}
            if (parsed) {
              await proxy.observe(key, provider.accountId, parsed);
              if (parsed.type === "response.created")
                provenanceEstablished = true;
              if (
                parsed.error?.status === 429 ||
                ["rate_limit_exceeded", "insufficient_quota"].includes(
                  parsed.error?.code,
                )
              )
                await prisma.codexAccount.update({
                  where: { id: provider.accountId },
                  data: {
                    status: "RATE_LIMITED",
                    rateLimitResetAt: null,
                    lastErrorCode: "RATE_LIMITED",
                  },
                });
            }
          }
          if (client.bufferedAmount > proxy.config.NATIVE_BODY_LIMIT_BYTES) {
            fail("Client backpressure limit exceeded.", 1013);
            return;
          }
          client.send(data, { binary });
        })
        .catch(() => fail("Unable to persist WebSocket session affinity."))
        .finally(() => {
          pendingOutputBytes -= size;
        });
    });
  })().catch(() =>
    fail("Native WebSocket account unavailable or unauthorized.", 1008),
  );
}
