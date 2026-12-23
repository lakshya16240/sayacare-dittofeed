import {
  DEVICE_REGISTERED_EVENT,
  toAnalyticsLabel,
} from "isomorphic-lib/src/mobilePush";
import { unwrap } from "isomorphic-lib/src/resultHandling/resultUtils";
import { schemaValidateWithErr } from "isomorphic-lib/src/resultHandling/schemaValidation";
import {
  ChannelType,
  InternalEventType,
  MobilePushAction,
  MobilePushProviderType,
  SearchDeliveriesResponseItem,
} from "isomorphic-lib/src/types";

import {
  collectMobilePushTemplates,
  inflateMobilePushTemplates,
  resolveDeviceTokens,
  toFcmMessage,
} from "./mobilePush";

const TOKEN_A = "a".repeat(64);
const TOKEN_B = "b".repeat(64);
const TOKEN_C = "c".repeat(64);

function registrationEvent(
  properties: Record<string, unknown>,
  timestamp = "2024-01-01T00:00:00",
) {
  return { event: DEVICE_REGISTERED_EVENT, timestamp, properties };
}

describe("resolveDeviceTokens", () => {
  it("resolves a bare token string from a Trait property", () => {
    expect(resolveDeviceTokens(TOKEN_A)).toEqual([{ token: TOKEN_A }]);
  });

  it("resolves a PerformedMany array of registration events", () => {
    const result = resolveDeviceTokens([
      registrationEvent({
        deviceToken: TOKEN_A,
        deviceId: "d1",
        platform: "Android",
      }),
      registrationEvent({
        deviceToken: TOKEN_B,
        deviceId: "d2",
        platform: "iOS",
      }),
    ]);
    expect(result).toEqual([
      { token: TOKEN_A, deviceId: "d1", platform: "android" },
      { token: TOKEN_B, deviceId: "d2", platform: "ios" },
    ]);
  });

  it("parses a JSON-encoded array, which only the test-send endpoint produces", () => {
    const raw = JSON.stringify([
      registrationEvent({ deviceToken: TOKEN_A, deviceId: "d1" }),
    ]);
    expect(resolveDeviceTokens(raw)).toEqual([
      { token: TOKEN_A, deviceId: "d1", platform: undefined },
    ]);
  });

  it("keeps only the newest token per deviceId", () => {
    // Input is newest-first, as produced by computePropertiesIncremental.
    const result = resolveDeviceTokens([
      registrationEvent({ deviceToken: TOKEN_B, deviceId: "same-phone" }),
      registrationEvent({ deviceToken: TOKEN_A, deviceId: "same-phone" }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]?.token).toEqual(TOKEN_B);
  });

  it("dedupes a token that migrated between deviceIds", () => {
    const result = resolveDeviceTokens([
      registrationEvent({ deviceToken: TOKEN_A, deviceId: "new-phone" }),
      registrationEvent({ deviceToken: TOKEN_A, deviceId: "old-phone" }),
    ]);
    expect(result).toEqual([
      { token: TOKEN_A, deviceId: "new-phone", platform: undefined },
    ]);
  });

  it("caps devices after deduping, so the cap is a device cap", () => {
    const events = Array.from({ length: 50 }, (_, i) =>
      registrationEvent({
        deviceToken: `${i}`.padStart(64, "x"),
        deviceId: `d${i}`,
      }),
    );
    expect(resolveDeviceTokens(events, { maxDevices: 10 })).toHaveLength(10);
  });

  it("skips garbage entries without failing the whole resolution", () => {
    const result = resolveDeviceTokens([
      null,
      42,
      { properties: {} },
      { properties: { deviceToken: "has whitespace in it" } },
      registrationEvent({ deviceToken: TOKEN_C }),
    ]);
    expect(result).toEqual([
      { token: TOKEN_C, deviceId: undefined, platform: undefined },
    ]);
  });

  it("returns an empty list for null, undefined and empty input", () => {
    expect(resolveDeviceTokens(null)).toEqual([]);
    expect(resolveDeviceTokens(undefined)).toEqual([]);
    expect(resolveDeviceTokens([])).toEqual([]);
    expect(resolveDeviceTokens("")).toEqual([]);
  });
});

describe("toFcmMessage", () => {
  it("puts title, body and image in data with no notification block, as samasyav3 does", () => {
    const message = unwrap(
      toFcmMessage({
        title: "Hello",
        body: "World",
        imageUrl: "https://example.com/a.png",
      }),
    );
    expect(message).toEqual({
      data: {
        title: "Hello",
        body: "World",
        imageURL: "https://example.com/a.png",
        customAction: "home",
      },
    });
  });

  it("sends redirectParams and no customAction for an external redirect", () => {
    const message = unwrap(
      toFcmMessage({
        title: "T",
        action: MobilePushAction.External,
        redirectUrl: "https://sayacare.in/offer",
      }),
    );
    expect(message.data).toEqual({
      title: "T",
      redirectParams: "https://sayacare.in/offer",
    });
  });

  it("sends the drug code as params2 for a product page", () => {
    const message = unwrap(
      toFcmMessage({
        title: "T",
        action: MobilePushAction.ProductPage,
        drugCode: "D123",
      }),
    );
    expect(message.data).toEqual({
      title: "T",
      customAction: "product_page",
      params2: "D123",
    });
  });

  it("drops a drug code or redirect URL the action does not use", () => {
    const message = unwrap(
      toFcmMessage({
        title: "T",
        action: MobilePushAction.Cart,
        drugCode: "D123",
        redirectUrl: "https://sayacare.in/offer",
      }),
    );
    expect(message.data).toEqual({ title: "T", customAction: "cart" });
  });

  it("rejects an external redirect without a URL and a product page without a drug code", () => {
    expect(
      toFcmMessage({ title: "T", action: MobilePushAction.External }).isErr(),
    ).toBe(true);
    expect(
      toFcmMessage({
        title: "T",
        action: MobilePushAction.ProductPage,
      }).isErr(),
    ).toBe(true);
  });

  it("sends the Dittofeed message id as dfMessageId", () => {
    const message = unwrap(toFcmMessage({ title: "T" }, "msg-1"));
    expect(message.data).toEqual({
      title: "T",
      customAction: "home",
      dfMessageId: "msg-1",
    });
  });

  it("merges custom data alongside the app's keys", () => {
    const message = unwrap(
      toFcmMessage({ title: "T", data: '{"orderId":"123"}' }),
    );
    expect(message.data).toEqual({
      orderId: "123",
      title: "T",
      customAction: "home",
    });
  });

  it("rejects custom data keys that Dittofeed sets", () => {
    for (const key of [
      "title",
      "imageURL",
      "customAction",
      "redirectParams",
      "dfMessageId",
    ]) {
      expect(toFcmMessage({ title: "T", data: `{"${key}":"x"}` }).isErr()).toBe(
        true,
      );
    }
  });

  it("rejects non-string data values, which FCM does not accept", () => {
    const result = toFcmMessage({ title: "T", data: '{"count":3}' });
    expect(result.isErr()).toBe(true);
  });

  it("rejects FCM's reserved data keys", () => {
    expect(toFcmMessage({ title: "T", data: '{"from":"x"}' }).isErr()).toBe(
      true,
    );
    expect(toFcmMessage({ title: "T", data: '{"google_x":"y"}' }).isErr()).toBe(
      true,
    );
  });

  it("sends the analytics label as fcmOptions.analyticsLabel", () => {
    const message = unwrap(
      toFcmMessage({ title: "T", analyticsLabel: "Cart_reminder" }),
    );
    expect(message.fcmOptions).toEqual({ analyticsLabel: "Cart_reminder" });
  });

  it("rejects an analytics label FCM would refuse", () => {
    expect(
      toFcmMessage({ title: "T", analyticsLabel: "Need Help" }).isErr(),
    ).toBe(true);
    expect(
      toFcmMessage({ title: "T", analyticsLabel: "x".repeat(51) }).isErr(),
    ).toBe(true);
  });

  it("maps Android delivery options without an android.notification block", () => {
    const message = unwrap(
      toFcmMessage({
        title: "T",
        android: { priority: "high", ttlSeconds: 60, collapseKey: "offers" },
      }),
    );
    expect(message.android).toEqual({
      priority: "high",
      ttl: 60000,
      collapseKey: "offers",
    });
  });
});

describe("toAnalyticsLabel", () => {
  it("turns a template name into a label FCM accepts", () => {
    expect(toAnalyticsLabel("Cart reminder 🛒")).toEqual("Cart_reminder");
    expect(toAnalyticsLabel("  Diwali  sale - 20%  ")).toEqual(
      "Diwali_sale_-_20%",
    );
    expect(toAnalyticsLabel("a".repeat(60))).toHaveLength(50);
  });

  it("gives no label when nothing in the name is allowed", () => {
    expect(toAnalyticsLabel("दवाई 💊")).toBeUndefined();
  });
});

describe("collect/inflate round trip", () => {
  it("drops fields that render to an empty string", () => {
    const definition = {
      title: "Hi {{ user.firstName }}",
      body: "Body",
      imageUrl: "{{ user.avatar }}",
      action: MobilePushAction.External,
      redirectUrl: "https://sayacare.in/{{ user.id }}",
      android: { collapseKey: "offers" },
    };
    const templates = collectMobilePushTemplates(definition);
    expect(Object.keys(templates).sort()).toEqual([
      "android.collapseKey",
      "body",
      "imageUrl",
      "redirectUrl",
      "title",
    ]);

    // renderLiquid returns "" (not undefined) for an unresolved field.
    const inflated = inflateMobilePushTemplates(
      {
        title: "Hi Matt",
        body: "Body",
        imageUrl: "",
        redirectUrl: "https://sayacare.in/u1",
        "android.collapseKey": "offers",
      },
      definition,
    );
    expect(inflated.title).toEqual("Hi Matt");
    expect(inflated.imageUrl).toBeUndefined();
    expect(inflated.redirectUrl).toEqual("https://sayacare.in/u1");
    expect(inflated.android).toEqual({ collapseKey: "offers" });
  });

  it("carries non-string literals through without rendering them", () => {
    const definition = {
      title: "T",
      action: MobilePushAction.Referral,
      android: { priority: "high" as const, ttlSeconds: 30 },
    };
    const inflated = inflateMobilePushTemplates({ title: "T" }, definition);
    expect(inflated.action).toEqual(MobilePushAction.Referral);
    expect(inflated.android).toEqual({ priority: "high", ttlSeconds: 30 });
  });

  it("ignores display fields left on templates saved before the data-only switch", () => {
    const legacy = {
      title: "T",
      android: { channelId: "default", priority: "high" as const },
      apns: { badge: "1", sound: "default" },
    };
    const rendered = { title: "T", "android.channelId": "default" };
    const message = unwrap(
      toFcmMessage(inflateMobilePushTemplates(rendered, legacy)),
    );
    expect(message).toEqual({
      data: { title: "T", customAction: "home" },
      android: { priority: "high" },
    });
  });
});

describe("mobile push deliveries", () => {
  // SearchDeliveriesResponseItem is a closed union and parseSearchDeliveryRow
  // returns null when validation fails, so a missing member here would drop
  // every push delivery from the deliveries table while the send still
  // succeeded -- a silent hole rather than an error.
  it("validates a real push delivery row, so deliveries are not silently dropped", () => {
    const variant = {
      type: ChannelType.MobilePush,
      provider: { type: MobilePushProviderType.Firebase },
      to: TOKEN_A,
      devices: [
        {
          token: TOKEN_A,
          deviceId: "d1",
          platform: "android",
          status: "Sent",
          fcmMessageId: "projects/p/messages/1",
        },
        {
          token: TOKEN_B,
          deviceId: "d2",
          platform: "ios",
          status: "Unregistered",
          errorCode: "messaging/registration-token-not-registered",
        },
      ],
      sentCount: 1,
      failureCount: 1,
      title: "Hello",
      body: "World",
      action: MobilePushAction.External,
      redirectUrl: "https://sayacare.in/offer",
      android: { priority: "high" },
    };

    // Shaped exactly as parseSearchDeliveryRow builds it.
    const unvalidatedItem = {
      sentAt: "2024-01-01 00:00:00",
      updatedAt: "2024-01-01 00:00:00",
      status: InternalEventType.MessageSent,
      originMessageId: "11111111-1111-1111-1111-111111111111",
      userId: "user-1",
      templateId: "22222222-2222-2222-2222-222222222222",
      journeyId: "33333333-3333-3333-3333-333333333333",
      channel: ChannelType.MobilePush,
      to: TOKEN_A,
      variant,
    };

    const result = schemaValidateWithErr(
      unvalidatedItem,
      SearchDeliveriesResponseItem,
    );
    if (result.isErr()) {
      throw new Error(
        `push delivery row failed validation: ${result.error.message}`,
      );
    }
    expect(result.isOk()).toBe(true);
  });
});
