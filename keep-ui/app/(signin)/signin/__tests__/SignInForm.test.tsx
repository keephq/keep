import { render, waitFor } from "@testing-library/react";
import { getProviders, signIn } from "next-auth/react";
import SignInForm from "../SignInForm";
import type { ClientSafeProvider } from "next-auth/lib/client";

jest.mock("next-auth/react", () => ({
  getProviders: jest.fn(),
  signIn: jest.fn(),
}));

jest.mock("@/app/actions/authactions", () => ({
  authenticate: jest.fn(),
  revalidateAfterAuth: jest.fn(),
}));

const getProvidersMock = getProviders as jest.MockedFunction<
  () => Promise<Record<string, ClientSafeProvider> | null>
>;

beforeEach(() => {
  jest.clearAllMocks();
  getProvidersMock.mockResolvedValue({
    oidc: {
      id: "oidc",
      name: "OIDC",
      type: "oidc",
      signinUrl: "/api/auth/signin/oidc",
      callbackUrl: "/api/auth/callback/oidc",
      redirectTo: "/api/auth/signin/oidc",
    },
  });
});

it("passes the original callback URL to automatic OIDC sign-in", async () => {
  const originalUrl = "http://localhost:3000/alerts/feed?preset=foo&view=all";

  render(<SignInForm searchParams={{ callbackUrl: originalUrl }} />);

  await waitFor(() => {
    expect(signIn).toHaveBeenCalledWith("oidc", { callbackUrl: originalUrl });
  });
});

it("falls back to the root route when the callback URL is absent", async () => {
  render(<SignInForm searchParams={{}} />);

  await waitFor(() => {
    expect(signIn).toHaveBeenCalledWith("oidc", { callbackUrl: "/" });
  });
});
