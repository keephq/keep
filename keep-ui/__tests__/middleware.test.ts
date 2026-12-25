const nodeUtil = require("node:util") as typeof import("node:util");
const streamWeb = require("node:stream/web") as typeof import("node:stream/web");
Object.assign(globalThis, {
  TextDecoder: nodeUtil.TextDecoder,
  TextEncoder: nodeUtil.TextEncoder,
  ReadableStream: streamWeb.ReadableStream,
});

const undici = require("undici") as typeof import("undici");
Object.assign(globalThis, {
  Headers: undici.Headers,
  Request: undici.Request,
  Response: undici.Response,
});

const { NextRequest } = require("next/server") as typeof import("next/server");
const { middleware } = require("../middleware") as typeof import("../middleware");

jest.mock("@/auth.config", () => ({ config: {} }));
jest.mock("next-auth", () => ({
  __esModule: true,
  default: jest.fn(() => ({
    auth: (callback?: (request: any) => unknown) =>
      callback
        ? (request: object) =>
            callback(Object.assign(request, { auth: null }))
        : Promise.resolve(null),
  })),
}));

describe("middleware authentication redirect", () => {
  it("preserves the complete original URL in the sign-in callback", async () => {
    const request = new NextRequest(
      "http://localhost/alerts/feed?preset=foo&view=all",
      {}
    );

    const response = await middleware(
      request,
      {} as Parameters<typeof middleware>[1]
    );
    if (!response) {
      throw new Error("Expected middleware to return a redirect response");
    }
    const location = response.headers.get("location");

    expect(location).not.toBeNull();
    expect(new URL(location as string).searchParams.get("callbackUrl")).toBe(
      "http://localhost/alerts/feed?preset=foo&view=all"
    );
  });
});
