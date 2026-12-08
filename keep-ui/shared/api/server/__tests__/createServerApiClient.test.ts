import { createServerApiClient } from "../createServerApiClient";
import { ApiClient } from "../../ApiClient";
import { headers } from "next/headers";
import { AuthType } from "@/utils/authenticationType";

jest.mock("@/auth", () => ({
  auth: jest.fn().mockResolvedValue({ accessToken: "session-token" }),
}));

jest.mock("@/shared/lib/server/getConfig", () => ({
  getConfig: jest.fn().mockReturnValue({ AUTH_TYPE: "OAUTH2PROXY" }),
}));

jest.mock("next/headers", () => ({
  headers: jest.fn(),
}));

jest.mock("../../ApiClient", () => ({
  ApiClient: jest.fn(),
}));

const mockedHeaders = headers as jest.MockedFunction<typeof headers>;
const MockedApiClient = ApiClient as unknown as jest.Mock;

function mockIncomingHeaders(values: Record<string, string>) {
  const lowerCased = new Map(
    Object.entries(values).map(([name, value]) => [name.toLowerCase(), value])
  );
  mockedHeaders.mockResolvedValue({
    get: (name: string) => lowerCased.get(name.toLowerCase()) ?? null,
  } as unknown as Awaited<ReturnType<typeof headers>>);
}

function forwardedHeaders(): Record<string, string> | undefined {
  const options = MockedApiClient.mock.calls[0][2];
  return options?.headers;
}

describe("createServerApiClient", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.KEEP_OAUTH2_PROXY_USER_HEADER;
    delete process.env.KEEP_OAUTH2_PROXY_EMAIL_HEADER;
    delete process.env.KEEP_OAUTH2_PROXY_ACCESS_TOKEN_HEADER;
    delete process.env.KEEP_OAUTH2_PROXY_ROLE_HEADER;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe("with AUTH_TYPE=OAUTH2PROXY", () => {
    beforeEach(() => {
      process.env.AUTH_TYPE = AuthType.OAUTH2PROXY;
    });

    it("forwards the oauth2-proxy identity headers", async () => {
      mockIncomingHeaders({
        "x-forwarded-user": "jdoe",
        "x-forwarded-email": "jdoe@example.com",
        "x-forwarded-access-token": "access-token",
        "x-forwarded-groups": "admins",
        "x-unrelated": "ignored",
      });

      await createServerApiClient();

      expect(forwardedHeaders()).toEqual({
        "x-forwarded-user": "jdoe",
        "x-forwarded-email": "jdoe@example.com",
        "x-forwarded-access-token": "access-token",
        "x-forwarded-groups": "admins",
      });
    });

    it("forwards the incoming cookie header", async () => {
      mockIncomingHeaders({
        "x-forwarded-user": "jdoe",
        cookie: "_oauth2_proxy=session-value; other=1",
      });

      await createServerApiClient();

      expect(forwardedHeaders()).toEqual({
        "x-forwarded-user": "jdoe",
        cookie: "_oauth2_proxy=session-value; other=1",
      });
    });

    it("does not add a cookie header when the request has none", async () => {
      mockIncomingHeaders({ "x-forwarded-user": "jdoe" });

      await createServerApiClient();

      expect(forwardedHeaders()).not.toHaveProperty("cookie");
    });

    it("uses custom identity header names from the environment", async () => {
      process.env.KEEP_OAUTH2_PROXY_USER_HEADER = "X-Auth-Request-User";
      mockIncomingHeaders({
        "x-auth-request-user": "jdoe",
        "x-forwarded-user": "ignored",
      });

      await createServerApiClient();

      expect(forwardedHeaders()).toEqual({ "x-auth-request-user": "jdoe" });
    });
  });

  it("forwards no request headers for other auth types", async () => {
    process.env.AUTH_TYPE = AuthType.NOAUTH;
    mockIncomingHeaders({ cookie: "session=1", "x-forwarded-user": "jdoe" });

    await createServerApiClient();

    expect(mockedHeaders).not.toHaveBeenCalled();
    expect(MockedApiClient.mock.calls[0]).toHaveLength(2);
  });
});
