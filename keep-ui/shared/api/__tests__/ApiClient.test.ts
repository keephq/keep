import { ApiClient } from "../ApiClient";
import { getSession, signOut as signOutClient } from "next-auth/react";
import { AuthType } from "@/utils/authenticationType";
import { Session } from "next-auth";
import { InternalConfig } from "@/types/internal-config";
import { ReadableStream as NodeReadableStream } from "stream/web";

// Mock dependencies
jest.mock("next-auth/react", () => ({
  getSession: jest.fn(),
  signOut: jest.fn(),
}));

jest.mock("@sentry/nextjs", () => ({
  captureException: jest.fn(),
}));

// Helper to create mock Response objects for Jest/Node environment
function createMockResponse(
  body: object,
  status: number,
  contentType = "application/json"
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => (name.toLowerCase() === "content-type" ? contentType : null),
    },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe("ApiClient", () => {
  let locationHref = "";

  const mockSession = {
    user: { id: "1", name: "Test User", email: "test@test.com" },
    accessToken: "test-token",
    tenantId: "test-tenant",
    userRole: "admin",
    expires: "2099-01-01",
  } as Session;

  const createConfig = (authType: AuthType): InternalConfig =>
    ({
      AUTH_TYPE: authType,
    }) as unknown as InternalConfig;

  beforeEach(() => {
    jest.clearAllMocks();
    (getSession as jest.Mock).mockReset();
    global.fetch = jest.fn();
    locationHref = "";

    // Mock window.location.href using Object.defineProperty
    Object.defineProperty(window, "location", {
      value: {
        href: "",
        origin: "http://localhost:3000",
      },
      writable: true,
      configurable: true,
    });

    Object.defineProperty(window.location, "href", {
      get: () => locationHref,
      set: (value: string) => {
        locationHref = value;
      },
      configurable: true,
    });
  });

  describe("handleResponse with 401 status", () => {
    it("should redirect to /oauth2/sign_out for OAUTH2PROXY auth type on 401", async () => {
      const client = new ApiClient(mockSession, createConfig(AuthType.OAUTH2PROXY));

      const mockResponse = createMockResponse(
        { message: "Unauthorized", detail: "Token expired" },
        401
      );

      await expect(
        client.handleResponse(mockResponse, "/test-url")
      ).rejects.toThrow();

      expect(locationHref).toBe("/oauth2/sign_out");
      expect(signOutClient).not.toHaveBeenCalled();
    });

    it("should call NextAuth signOut for DB auth type on 401", async () => {
      const client = new ApiClient(mockSession, createConfig(AuthType.DB));

      const mockResponse = createMockResponse(
        { message: "Unauthorized", detail: "Token expired" },
        401
      );

      await expect(
        client.handleResponse(mockResponse, "/test-url")
      ).rejects.toThrow();

      expect(signOutClient).toHaveBeenCalled();
      expect(locationHref).toBe("");
    });

    it("should call NextAuth signOut for AUTH0 auth type on 401", async () => {
      const client = new ApiClient(mockSession, createConfig(AuthType.AUTH0));

      const mockResponse = createMockResponse(
        { message: "Unauthorized", detail: "Token expired" },
        401
      );

      await expect(
        client.handleResponse(mockResponse, "/test-url")
      ).rejects.toThrow();

      expect(signOutClient).toHaveBeenCalled();
      expect(locationHref).toBe("");
    });

    it("should call NextAuth signOut for KEYCLOAK auth type on 401", async () => {
      const client = new ApiClient(mockSession, createConfig(AuthType.KEYCLOAK));

      const mockResponse = createMockResponse(
        { message: "Unauthorized", detail: "Token expired" },
        401
      );

      await expect(
        client.handleResponse(mockResponse, "/test-url")
      ).rejects.toThrow();

      expect(signOutClient).toHaveBeenCalled();
      expect(locationHref).toBe("");
    });

    it("should not sign out on server side (isServer=true)", async () => {
      // Temporarily mock typeof window to simulate server
      const originalWindow = global.window;
      // @ts-ignore
      delete global.window;

      const client = new ApiClient(mockSession, createConfig(AuthType.OAUTH2PROXY));

      // Restore window for test assertions
      global.window = originalWindow;

      const mockResponse = createMockResponse(
        { message: "Unauthorized", detail: "Token expired" },
        401
      );

      await expect(
        client.handleResponse(mockResponse, "/test-url")
      ).rejects.toThrow();

      // On server side, neither redirect nor signOut should be called
      expect(signOutClient).not.toHaveBeenCalled();
    });
  });

  describe("handleResponse with successful response", () => {
    it("should return JSON data for successful response", async () => {
      const client = new ApiClient(mockSession, createConfig(AuthType.DB));
      const responseData = { id: 1, name: "test" };

      const mockResponse = createMockResponse(responseData, 200);

      const result = await client.handleResponse(mockResponse, "/test-url");

      expect(result).toEqual(responseData);
      expect(signOutClient).not.toHaveBeenCalled();
    });
  });

  describe("request with 401 status", () => {
    const unauthorizedResponse = () =>
      createMockResponse(
        { message: "Unauthorized", detail: "Token expired" },
        401
      );

    it("should share one session refresh between concurrent requests and retry with the fresh token", async () => {
      const firstClient = new ApiClient(
        mockSession,
        createConfig(AuthType.OIDC)
      );
      const secondClient = new ApiClient(
        mockSession,
        createConfig(AuthType.OIDC)
      );
      const postBody = { name: "updated" };
      const fetchMock = global.fetch as jest.Mock;
      fetchMock
        .mockResolvedValueOnce(unauthorizedResponse())
        .mockResolvedValueOnce(unauthorizedResponse())
        .mockResolvedValueOnce(createMockResponse({ id: "get-result" }, 200))
        .mockResolvedValueOnce(createMockResponse({ id: "post-result" }, 200));

      let resolveSession!: (session: Session | null) => void;
      const pendingSession = new Promise<Session | null>((resolve) => {
        resolveSession = resolve;
      });
      (getSession as jest.Mock).mockReturnValue(pendingSession);

      const requests = Promise.all([
        firstClient.get("/first"),
        secondClient.post("/second", postBody),
      ]);
      requests.catch(() => undefined);
      await Promise.resolve();

      expect(getSession).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      resolveSession({ ...mockSession, accessToken: "fresh-token" });

      await expect(requests).resolves.toEqual([
        { id: "get-result" },
        { id: "post-result" },
      ]);
      expect(getSession).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(fetchMock.mock.calls[2][1].headers).toMatchObject({
        Authorization: "Bearer fresh-token",
      });
      expect(fetchMock.mock.calls[3][1]).toMatchObject({
        body: JSON.stringify(postBody),
        headers: {
          Authorization: "Bearer fresh-token",
          "Content-Type": "application/json",
          "ngrok-skip-browser-warning": true,
        },
      });
      expect(signOutClient).not.toHaveBeenCalled();
    });

    it("should retry only once when the refreshed request returns 401", async () => {
      const client = new ApiClient(mockSession, createConfig(AuthType.OIDC));
      const fetchMock = global.fetch as jest.Mock;
      fetchMock
        .mockResolvedValueOnce(unauthorizedResponse())
        .mockResolvedValueOnce(unauthorizedResponse());
      (getSession as jest.Mock).mockResolvedValue({
        ...mockSession,
        accessToken: "fresh-token",
      });

      await expect(client.get("/test-url")).rejects.toThrow("Unauthorized");

      expect(getSession).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(signOutClient).toHaveBeenCalledTimes(1);
    });

    it("should process the original 401 when session refresh returns null", async () => {
      const client = new ApiClient(mockSession, createConfig(AuthType.OIDC));
      const fetchMock = global.fetch as jest.Mock;
      fetchMock.mockResolvedValueOnce(unauthorizedResponse());
      (getSession as jest.Mock).mockResolvedValue(null);

      await expect(client.get("/test-url")).rejects.toThrow("Unauthorized");

      expect(getSession).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(signOutClient).toHaveBeenCalledTimes(1);
    });

    it("should process the original 401 when session refresh rejects", async () => {
      const client = new ApiClient(mockSession, createConfig(AuthType.OIDC));
      const fetchMock = global.fetch as jest.Mock;
      fetchMock.mockResolvedValueOnce(unauthorizedResponse());
      (getSession as jest.Mock).mockRejectedValue(new Error("Refresh failed"));

      await expect(client.get("/test-url")).rejects.toThrow("Unauthorized");

      expect(getSession).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(signOutClient).toHaveBeenCalledTimes(1);
    });

    it("should process the original 401 when the access token is unchanged", async () => {
      const client = new ApiClient(mockSession, createConfig(AuthType.OIDC));
      const fetchMock = global.fetch as jest.Mock;
      fetchMock.mockResolvedValueOnce(unauthorizedResponse());
      (getSession as jest.Mock).mockResolvedValue(mockSession);

      await expect(client.get("/test-url")).rejects.toThrow("Unauthorized");

      expect(getSession).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(signOutClient).toHaveBeenCalledTimes(1);
    });

    it.each([AuthType.DB, AuthType.AUTH0, AuthType.NOAUTH])(
      "should preserve signout without refreshing for %s auth",
      async (authType) => {
        const client = new ApiClient(mockSession, createConfig(authType));
        const fetchMock = global.fetch as jest.Mock;
        fetchMock.mockResolvedValueOnce(unauthorizedResponse());

        await expect(client.get("/test-url")).rejects.toThrow("Unauthorized");

        expect(getSession).not.toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(signOutClient).toHaveBeenCalledTimes(1);
      }
    );

    it("should preserve the OAuth2Proxy redirect without refreshing", async () => {
      const client = new ApiClient(
        mockSession,
        createConfig(AuthType.OAUTH2PROXY)
      );
      const fetchMock = global.fetch as jest.Mock;
      fetchMock.mockResolvedValueOnce(unauthorizedResponse());

      await expect(client.get("/test-url")).rejects.toThrow("Unauthorized");

      expect(getSession).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(locationHref).toBe("/oauth2/sign_out");
      expect(signOutClient).not.toHaveBeenCalled();
    });

    it("should process a server-side 401 without refreshing or signing out", async () => {
      const originalWindow = global.window;
      const originalApiUrl = process.env.API_URL;
      process.env.API_URL = "http://keep-api";
      // @ts-ignore
      delete global.window;
      const client = new ApiClient(mockSession, createConfig(AuthType.OIDC));
      global.window = originalWindow;
      const fetchMock = global.fetch as jest.Mock;
      fetchMock.mockResolvedValueOnce(unauthorizedResponse());

      try {
        await expect(client.get("/test-url")).rejects.toThrow("Unauthorized");
      } finally {
        process.env.API_URL = originalApiUrl;
      }

      expect(getSession).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(signOutClient).not.toHaveBeenCalled();
    });

    it("should not refresh or replay a request with a ReadableStream body", async () => {
      const originalReadableStream = Object.getOwnPropertyDescriptor(
        global,
        "ReadableStream"
      );
      Object.defineProperty(global, "ReadableStream", {
        value: NodeReadableStream,
        configurable: true,
      });
      const client = new ApiClient(mockSession, createConfig(AuthType.OIDC));
      const fetchMock = global.fetch as jest.Mock;
      const body = new ReadableStream();
      fetchMock.mockResolvedValueOnce(unauthorizedResponse());

      try {
        await expect(
          client.post("/test-url", undefined, { body })
        ).rejects.toThrow("Unauthorized");
      } finally {
        if (originalReadableStream) {
          Object.defineProperty(
            global,
            "ReadableStream",
            originalReadableStream
          );
        } else {
          // @ts-ignore
          delete global.ReadableStream;
        }
      }

      expect(getSession).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][1].body).toBe(body);
      expect(signOutClient).toHaveBeenCalledTimes(1);
    });
  });
});
