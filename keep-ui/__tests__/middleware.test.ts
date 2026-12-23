const { TextDecoder, TextEncoder } = require("node:util");
const { ReadableStream } = require("node:stream/web");
Object.assign(globalThis, { TextDecoder, TextEncoder, ReadableStream });

const { Headers, Request, Response } = require("undici") as typeof import("undici");
Object.assign(globalThis, { Headers, Request, Response });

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
      "http://localhost/alerts/feed?preset=foo&view=all"
    );

    const response = await middleware(request);
    const location = response.headers.get("location");

    expect(location).not.toBeNull();
    expect(new URL(location as string).searchParams.get("callbackUrl")).toBe(
      "http://localhost/alerts/feed?preset=foo&view=all"
    );
  });
});
