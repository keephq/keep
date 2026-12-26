jest.mock("next-auth", () => ({
  AuthError: class AuthError extends Error {},
}));

jest.mock("next-auth/providers/credentials", () => ({
  __esModule: true,
  default: (options: unknown) => options,
}));
jest.mock("next-auth/providers/keycloak", () => ({
  __esModule: true,
  default: (options: unknown) => options,
}));
jest.mock("next-auth/providers/auth0", () => ({
  __esModule: true,
  default: (options: unknown) => options,
}));
jest.mock("next-auth/providers/microsoft-entra-id", () => ({
  __esModule: true,
  default: (options: unknown) => options,
}));
jest.mock("next-auth/providers/okta", () => ({
  __esModule: true,
  default: (options: unknown) => options,
}));
jest.mock("next-auth/providers/onelogin", () => ({
  __esModule: true,
  default: (options: unknown) => options,
}));

type JwtCallback = (args: {
  token: any;
  user?: any;
  account?: any;
  profile?: any;
}) => Promise<any>;

const NOW = 1_700_000_000_000;
const originalAuthType = process.env.AUTH_TYPE;
const originalIssuer = process.env.KEEP_OIDC_ISSUER;
const originalClientId = process.env.KEEP_OIDC_CLIENT_ID;
const originalClientSecret = process.env.KEEP_OIDC_CLIENT_SECRET;

let jwtCallback: JwtCallback;

function createUnsignedJwt(exp?: number): string {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const payload = exp === undefined ? { sub: "user-1" } : { sub: "user-1", exp };
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(payload)}.`;
}

function createAccount(idToken: string, expiresIn = 3600) {
  return {
    provider: "oidc",
    access_token: "access-token",
    id_token: idToken,
    refresh_token: "initial-refresh-token",
    expires_in: expiresIn,
  };
}

describe("OIDC bearer expiration", () => {
  beforeAll(() => {
    process.env.AUTH_TYPE = "OIDC";
    process.env.KEEP_OIDC_ISSUER = "https://idp.example.com";
    process.env.KEEP_OIDC_CLIENT_ID = "keep-ui";
    process.env.KEEP_OIDC_CLIENT_SECRET = "client-secret";

    jest.isolateModules(() => {
      const { config } = require("../auth.config");
      jwtCallback = config.callbacks.jwt as JwtCallback;
    });
  });

  afterAll(() => {
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    };
    restore("AUTH_TYPE", originalAuthType);
    restore("KEEP_OIDC_ISSUER", originalIssuer);
    restore("KEEP_OIDC_CLIENT_ID", originalClientId);
    restore("KEEP_OIDC_CLIENT_SECRET", originalClientSecret);
  });

  beforeEach(() => {
    jest.spyOn(Date, "now").mockReturnValue(NOW);
    global.fetch = jest.fn();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("uses the ID token exp on initial sign-in when it expires before expires_in", async () => {
    const bearerExp = NOW / 1000 + 300;
    const idToken = createUnsignedJwt(bearerExp);

    const result = await jwtCallback({
      token: {},
      user: { id: "user-1" },
      account: createAccount(idToken),
      profile: { groups: [] },
    });

    expect(result.accessToken).toBe(idToken);
    expect(result.accessTokenExpires).toBe(bearerExp * 1000);
  });

  it("uses the refreshed ID token exp when it expires before expires_in", async () => {
    const bearerExp = NOW / 1000 + 300;
    const freshIdToken = createUnsignedJwt(bearerExp);
    const fetchMock = global.fetch as jest.Mock;
    fetchMock
      .mockResolvedValueOnce({
        json: async () => ({
          token_endpoint: "https://idp.example.com/token",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          access_token: "fresh-access-token",
          id_token: freshIdToken,
          refresh_token: "fresh-refresh-token",
          expires_in: 3600,
        }),
      });

    const result = await jwtCallback({
      token: {
        accessToken: "expired-id-token",
        accessTokenExpires: NOW - 1000,
        refreshToken: "stored-refresh-token",
      },
    });

    expect(result.accessToken).toBe(freshIdToken);
    expect(result.accessTokenExpires).toBe(bearerExp * 1000);
    expect(result.refreshToken).toBe("fresh-refresh-token");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a malformed bearer", "not-a-jwt"],
    ["a bearer without exp", createUnsignedJwt()],
  ])("falls back to expires_in for %s", async (_description, bearer) => {
    const result = await jwtCallback({
      token: {},
      user: { id: "user-1" },
      account: createAccount(bearer),
      profile: { groups: [] },
    });

    expect(result.accessTokenExpires).toBe(NOW + 3600 * 1000);
  });

  it("uses expires_in when it expires before the ID token exp", async () => {
    const bearerExp = NOW / 1000 + 3600;

    const result = await jwtCallback({
      token: {},
      user: { id: "user-1" },
      account: createAccount(createUnsignedJwt(bearerExp), 300),
      profile: { groups: [] },
    });

    expect(result.accessTokenExpires).toBe(NOW + 300 * 1000);
  });
});
