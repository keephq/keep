import { auth } from "@/auth";
import { getConfig } from "@/shared/lib/server/getConfig";
import { ApiClient } from "../ApiClient";
import { AuthType } from "@/utils/authenticationType";
import { headers } from "next/headers";

interface OAuth2ProxyHeaderConfig {
  userHeader: string;
  emailHeader: string;
  accessTokenHeader: string;
  groupsHeader: string;
}

const DEFAULT_OAUTH2_HEADERS: OAuth2ProxyHeaderConfig = {
  userHeader: "x-forwarded-user",
  emailHeader: "x-forwarded-email",
  accessTokenHeader: "x-forwarded-access-token",
  groupsHeader: "x-forwarded-groups",
};

function getOAuth2HeaderConfig(): OAuth2ProxyHeaderConfig {
  return {
    userHeader:
      process.env.KEEP_OAUTH2_PROXY_USER_HEADER?.toLowerCase() ||
      DEFAULT_OAUTH2_HEADERS.userHeader,
    emailHeader:
      process.env.KEEP_OAUTH2_PROXY_EMAIL_HEADER?.toLowerCase() ||
      DEFAULT_OAUTH2_HEADERS.emailHeader,
    accessTokenHeader:
      process.env.KEEP_OAUTH2_PROXY_ACCESS_TOKEN_HEADER?.toLowerCase() ||
      DEFAULT_OAUTH2_HEADERS.accessTokenHeader,
    groupsHeader:
      process.env.KEEP_OAUTH2_PROXY_ROLE_HEADER?.toLowerCase() ||
      DEFAULT_OAUTH2_HEADERS.groupsHeader,
  };
}

/**
 * Creates an API client configured for server-side usage
 * @throws {Error} If authentication fails or configuration cannot be loaded
 * @returns {Promise<ApiClient>} Configured API client instance
 */
export async function createServerApiClient(): Promise<ApiClient> {
  try {
    const session = await auth();
    const config = getConfig();

    if (process.env.AUTH_TYPE === AuthType.OAUTH2PROXY) {
      const headersList = await headers();
      const oauth2Headers: Record<string, string> = {};
      const headerConfig = getOAuth2HeaderConfig();

      // Get header values using configured names but keep the original names
      for (const headerName of [
        headerConfig.userHeader,
        headerConfig.emailHeader,
        headerConfig.accessTokenHeader,
        headerConfig.groupsHeader,
      ]) {
        const value = headersList.get(headerName);
        if (value) {
          oauth2Headers[headerName] = value;
        }
      }

      // Forward the session cookie so that reverse proxies or sidecars which
      // authenticate backend requests by session (e.g. oauth2-proxy) accept
      // server-side requests made on behalf of the user.
      const cookieValue = headersList.get("cookie");
      if (cookieValue) {
        oauth2Headers["cookie"] = cookieValue;
      }

      return new ApiClient(session, config, { headers: oauth2Headers });
    }

    return new ApiClient(session, config);
  } catch (error: unknown) {
    if (error instanceof Error) {
      throw new Error(`Failed to create server API client: ${error.message}`);
    }
    throw new Error("Failed to create server API client: Unknown error");
  }
}
