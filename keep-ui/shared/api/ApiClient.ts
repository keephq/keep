import { InternalConfig } from "@/types/internal-config";
import { Session } from "next-auth";
import { KeepApiError, KeepApiReadOnlyError } from "./KeepApiError";
import { getApiUrlFromConfig } from "@/shared/lib/getApiUrlFromConfig";
import { getApiURL } from "@/utils/apiUrl";
import * as Sentry from "@sentry/nextjs";
import { getSession, signOut as signOutClient } from "next-auth/react";
import { GuestSession } from "@/types/auth";
import { AuthType } from "@/utils/authenticationType";

const REFRESHABLE_AUTH_TYPES = new Set<InternalConfig["AUTH_TYPE"]>([
  AuthType.KEYCLOAK,
  AuthType.OKTA,
  AuthType.ONELOGIN,
  AuthType.OIDC,
]);

let sessionRefreshPromise: Promise<Session | null> | null = null;

function refreshSession(): Promise<Session | null> {
  if (!sessionRefreshPromise) {
    sessionRefreshPromise = getSession().finally(() => {
      sessionRefreshPromise = null;
    });
  }
  return sessionRefreshPromise;
}

const READ_ONLY_ALLOWED_METHODS = ["GET", "OPTIONS"];
const READ_ONLY_ALWAYS_ALLOWED_URLS = [
  "/alerts/audit",
  "/alerts/facets/options",
  "/alerts/query",
  "/incidents/facets/options",
  "/workflows/query",
  "/workflows/facets/options",
];

interface ApiClientOptions {
  headers?: Record<string, string>;
}

export class ApiClient {
  private readonly isServer: boolean;
  private readonly additionalHeaders: Record<string, string>;

  constructor(
    private readonly session: Session | GuestSession | null,
    private readonly config: InternalConfig | null,
    options: ApiClientOptions = {}
  ) {
    this.isServer = typeof window === "undefined";
    this.additionalHeaders = options.headers || {};
  }

  isReady() {
    return !!this.session && !!this.config;
  }

  getHeaders(session = this.session) {
    if (!session || !session.accessToken) {
      throw new Error("No valid session or access token found");
    }
    // Guest session
    if (session.accessToken === "unauthenticated") {
      return this.additionalHeaders;
    }
    return {
      Authorization: `Bearer ${session.accessToken}`,
      "ngrok-skip-browser-warning": true,
      ...this.additionalHeaders,
    };
  }

  getToken() {
    return this.session?.accessToken;
  }

  getApiBaseUrl() {
    if (this.isServer) {
      return getApiURL();
    }
    const baseUrl = getApiUrlFromConfig(this.config);
    if (baseUrl.startsWith("/")) {
      return `${window.location.origin}${baseUrl}`;
    }
    return baseUrl;
  }

  async handleResponse(response: Response, url: string) {
    // Ensure that the fetch was successful
    if (!response.ok) {
      // if the response has detail field, throw the detail field
      if (response.headers.get("content-type")?.includes("application/json")) {
        const data = await response.json();
        if (response.status === 401) {
          // on server, middleware will handle the sign out
          if (!this.isServer) {
            // For OAUTH2PROXY auth, redirect to oauth2-proxy's sign_out endpoint
            if (this.config?.AUTH_TYPE === AuthType.OAUTH2PROXY) {
              window.location.href = "/oauth2/sign_out";
            } else {
              await signOutClient();
            }
          }
          throw new KeepApiError(
            `${data.message || data.detail}`,
            url,
            `You probably just need to sign in again.`,
            data,
            response.status
          );
        }
        if (response.status === 403 && data.detail.includes("Read only")) {
          throw new KeepApiReadOnlyError(
            "Application is in read-only mode",
            url,
            "The application is currently in read-only mode. Modifications are not allowed.",
            { readOnly: true },
            403
          );
        } else {
          throw new KeepApiError(
            `${data.message || data.detail}`,
            url,
            `Please try again. If the problem persists, please contact support.`,
            data,
            response.status
          );
        }
      }
      throw new Error("An error occurred while fetching the data");
    }

    if (response.headers.get("content-length") === "0") {
      return null;
    }

    try {
      if (response.headers.get("content-type")?.includes("application/json")) {
        return await response.json();
      }
      return await response.text();
    } catch (error) {
      console.error(error);
      if (!this.config?.SENTRY_DISABLED) {
        Sentry.captureException(error);
      }
      return null;
    }
  }

  async request<T = any>(
    url: string,
    requestInit: RequestInit = {}
  ): Promise<T> {
    if (!this.config) {
      throw new Error("No config found");
    }

    // Add read-only check for modification requests
    if (
      this.config.READ_ONLY &&
      !READ_ONLY_ALLOWED_METHODS.includes(requestInit.method || "") &&
      !READ_ONLY_ALWAYS_ALLOWED_URLS.some((allowedUrl) =>
        url.startsWith(allowedUrl)
      )
    ) {
      throw new KeepApiReadOnlyError(
        "Application is in read-only mode",
        url,
        "The application is currently in read-only mode. Modifications are not allowed.",
        { readOnly: true },
        403
      );
    }

    const apiUrl = this.isServer
      ? getApiURL()
      : getApiUrlFromConfig(this.config);
    const fullUrl = apiUrl + url;

    const executeRequest = (session = this.session) =>
      fetch(fullUrl, {
        ...requestInit,
        headers: {
          ...(this.getHeaders(session) as HeadersInit),
          ...requestInit.headers,
        },
      });

    let response = await executeRequest();
    const canRefresh =
      response.status === 401 &&
      !this.isServer &&
      REFRESHABLE_AUTH_TYPES.has(this.config.AUTH_TYPE) &&
      !(
        typeof ReadableStream !== "undefined" &&
        requestInit.body instanceof ReadableStream
      );

    if (canRefresh) {
      let refreshedSession: Session | null;
      try {
        refreshedSession = await refreshSession();
      } catch {
        return this.handleResponse(response, url);
      }

      if (
        refreshedSession?.accessToken &&
        refreshedSession.accessToken !== this.session?.accessToken
      ) {
        response = await executeRequest(refreshedSession);
      }
    }

    return this.handleResponse(response, url);
  }

  async get<T = any>(url: string, requestInit: RequestInit = {}) {
    return this.request<T>(url, { method: "GET", ...requestInit });
  }

  async post<T = any>(
    url: string,
    data?: any,
    { headers, ...requestInit }: RequestInit = {}
  ) {
    return this.request<T>(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...headers,
      },
      body: data ? JSON.stringify(data) : undefined,
      ...requestInit,
    });
  }

  async put<T = any>(
    url: string,
    data?: any,
    { headers, ...requestInit }: RequestInit = {}
  ) {
    return this.request<T>(url, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        ...headers,
      },
      body: data ? JSON.stringify(data) : undefined,
      ...requestInit,
    });
  }

  async patch<T = any>(
    url: string,
    data?: any,
    { headers, ...requestInit }: RequestInit = {}
  ) {
    return this.request<T>(url, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...headers,
      },
      body: data ? JSON.stringify(data) : undefined,
      ...requestInit,
    });
  }

  async delete<T = any>(
    url: string,
    data?: any,
    { headers, ...requestInit }: RequestInit = {}
  ) {
    return this.request<T>(url, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        ...headers,
      },
      body: data ? JSON.stringify(data) : undefined,
      ...requestInit,
    });
  }
}
