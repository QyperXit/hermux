import { createECDH } from "node:crypto";
import { afterAll, describe, expect, test } from "bun:test";
import { createPush, webPushSend, type Payload, type Send } from "../server/push";
import type { PushStore, Subscription } from "../server/push-store";
import { makePush, removePushFolders, subscription } from "./support/push";

afterAll(removePushFolders);

const payload: Payload = { title: "weather-app · tab 2 needs you", body: "Which database?", pane_id: "w8:p1", tag: "pane-w8:p1" };
const A = subscription("a");
const B = subscription("b");

describe("broadcast", () => {
  test("sends the payload, exactly as given, to every saved subscription", async () => {
    const { push, fake } = makePush({ saved: [A, B] });
    await push.broadcast(payload);
    expect(fake.sent).toEqual([
      { endpoint: A.endpoint, payload },
      { endpoint: B.endpoint, payload },
    ]);
  });

  test("with no subscription it sends nothing", async () => {
    const { push, fake } = makePush();
    expect(push.hasSubscribers()).toBe(false);
    await push.broadcast(payload);
    expect(fake.attempts).toEqual([]);
  });

  test("one phone failing doesn't stop the other", async () => {
    const { push, fake } = makePush({ saved: [A, B] });
    fake.answer(A.endpoint, 400);
    await push.broadcast(payload);
    expect(fake.sent.map((entry) => entry.endpoint)).toEqual([B.endpoint]);
  });
});

describe("a subscription the push service says is gone", () => {
  for (const status of [404, 410]) {
    test(`is removed on ${status}, once, without a second try`, async () => {
      const { push, fake, store } = makePush({ saved: [A, B] });
      fake.answer(A.endpoint, status);
      await push.broadcast(payload);
      expect(fake.attempts.filter((endpoint) => endpoint === A.endpoint)).toHaveLength(1);
      expect(store.subscriptions()).toEqual([B]);
    });
  }

  for (const status of [400, 401, 403, 413]) {
    test(`is kept on ${status}, which says the request was wrong, not that the phone is gone, and isn't tried again`, async () => {
      const { push, fake, store } = makePush({ saved: [A] });
      fake.answer(A.endpoint, status);
      await push.broadcast(payload);
      expect(fake.attempts).toHaveLength(1);
      expect(store.subscriptions()).toEqual([A]);
    });
  }
});

describe("a failure that may pass", () => {
  for (const failure of [500, 502, 503, 429, "network"] as const) {
    test(`${failure} is tried once more, and the second try delivers`, async () => {
      const { push, fake, logs } = makePush({ saved: [A] });
      fake.answer(A.endpoint, failure);
      await push.broadcast(payload);
      expect(fake.attempts).toEqual([A.endpoint, A.endpoint]);
      expect(fake.sent).toEqual([{ endpoint: A.endpoint, payload }]);
      expect(logs).toEqual([]);
    });
  }

  test("is tried only once more: two failures give up, keep the subscription and log it", async () => {
    const { push, fake, store, logs } = makePush({ saved: [A] });
    fake.answer(A.endpoint, 503, 503, 503);
    await push.broadcast(payload);
    expect(fake.attempts).toHaveLength(2);
    expect(fake.sent).toEqual([]);
    expect(store.subscriptions()).toEqual([A]);
    expect(logs).toEqual(["Push: the push service didn't accept a notification (503)."]);
  });

  test("a retry that finds the subscription gone removes it", async () => {
    const { push, fake, store } = makePush({ saved: [A] });
    fake.answer(A.endpoint, 503, 410);
    await push.broadcast(payload);
    expect(store.subscriptions()).toEqual([]);
  });

  test("waits before the second try", async () => {
    const { store, fake } = makePush({ saved: [A] });
    const push = createPush({ store, send: fake.send, retryMs: 60, log: () => {} });
    fake.answer(A.endpoint, 503);
    const started = Date.now();
    await push.broadcast(payload);
    expect(Date.now() - started).toBeGreaterThanOrEqual(55);
  });
});

describe("logs", () => {
  test("name no endpoint, key or message from the push service", async () => {
    const { push, fake, logs, store } = makePush({ saved: [A, B] });
    fake.answer(A.endpoint, 410);
    fake.answer(B.endpoint, "network", "network");
    await push.broadcast(payload);
    expect(logs).toHaveLength(2);
    const secrets = [A.endpoint, B.endpoint, A.keys.auth, B.keys.auth, A.keys.p256dh, store.vapid().privateKey, store.vapid().publicKey, "connect ECONNREFUSED"];
    for (const secret of secrets) expect(logs.join("\n")).not.toContain(secret);
  });

  const phone = createECDH("prime256v1");
  phone.generateKeys();
  // Nothing listens on port 1, so web-push's own failures come without leaving the laptop.
  const real = { endpoint: "https://127.0.0.1:1/send/secret-phone", keys: { p256dh: phone.getPublicKey("base64url"), auth: "A".repeat(22) } };
  const throwing = (error: unknown): Send => async () => {
    throw error;
  };
  for (const [reason, saved, sender] of [
    ["ECONNREFUSED", real, (store) => webPushSend(store)],
    ["AGENTS_PUSH_SUBJECT isn't a mailto: or https: address", real, (store) => webPushSend(store, "secret-me@example.com")],
    ["AGENTS_PUSH_SUBJECT isn't a mailto: or https: address", real, (store) => webPushSend(store, "http://secret-me.example.com")],
    ["the server's push keys are damaged", real, (store) => webPushSend({ ...store, vapid: () => ({ publicKey: "secret-public", privateKey: "secret-private" }) })],
    ["the phone's saved keys are damaged", A, (store) => webPushSend(store)],
    ["the phone's saved keys are damaged", { ...real, keys: { ...real.keys, auth: "secret" } }, (store) => webPushSend(store)],
    ["no answer in time", A, () => throwing(new Error("Socket timeout"))],
    ["an unexpected TypeError", A, () => throwing(new TypeError(`fetch failed for ${A.endpoint}`))],
    ["an unexpected Error", A, () => throwing(Object.assign(new Error("failed"), { code: A.endpoint }))],
    ["an unexpected error", A, () => throwing(A.endpoint)],
  ] as [string, Subscription, (store: PushStore) => Send][]) {
    test(`with no answer from the push service, say why, naming nothing secret: ${reason}`, async () => {
      const { store } = makePush({ saved: [saved] });
      const logs: string[] = [];
      await createPush({ store, send: sender(store), retryMs: 0, log: (message) => void logs.push(message) }).broadcast(payload);
      expect(logs).toEqual([`Push: a notification couldn't be sent (${reason}).`]);
    });
  }
});

describe("keys", () => {
  test("the public key is the store's, and the private key is never offered", () => {
    const { push, store } = makePush();
    expect(push.publicKey()).toBe(store.vapid().publicKey);
    expect(JSON.stringify(Object.keys(push))).not.toContain("private");
  });
});
