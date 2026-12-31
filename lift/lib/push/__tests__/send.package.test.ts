// @vitest-environment node
import { createECDH, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { afterEach, expect, it, vi } from "vitest";
import { generateVAPIDKeys } from "web-push";
import { webPushSender } from "../send";

// The real web-push package, with only the network call replaced. send.test.ts mocks the
// package, so it cannot notice an update that changes what the package exports.

afterEach(() => vi.restoreAllMocks());

it("sends an encrypted, signed push through the installed web-push package", async () => {
  const request = vi.spyOn(https, "request").mockImplementation(((_options: unknown, onResponse: (res: unknown) => void) => {
    const res = Object.assign(new EventEmitter(), { statusCode: 201, headers: {} });
    return Object.assign(new EventEmitter(), {
      write: () => true,
      end: () => {
        onResponse(res);
        res.emit("end");
      },
    });
  }) as unknown as typeof https.request);

  const vapid = generateVAPIDKeys();
  const phone = createECDH("prime256v1");
  const sub = {
    endpoint: "https://web.push.apple.com/abc",
    keys: { p256dh: phone.generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url") },
  };
  const env = { NEXT_PUBLIC_VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: "mailto:a@b.c" };

  expect(await webPushSender(env)(sub, "{}")).toEqual({ ok: true });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toMatchObject({
    hostname: "web.push.apple.com",
    path: "/abc",
    method: "POST",
    headers: { "Content-Encoding": "aes128gcm", Authorization: expect.stringMatching(/^vapid t=/) },
  });
});
