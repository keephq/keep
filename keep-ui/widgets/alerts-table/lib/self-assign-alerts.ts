import type { AlertDto } from "@/entities/alerts/model";
import type { ApiClient } from "@/shared/api/ApiClient";

/** Assign selected alerts using the same endpoint as the single-alert action. */
export async function selfAssignAlerts(
  api: Pick<ApiClient, "post">,
  alerts: Pick<AlertDto, "fingerprint" | "lastReceived">[]
): Promise<{ succeeded: string[]; failed: string[] }> {
  const succeeded: string[] = [];
  const failed: string[] = [];

  // Keep requests sequential: assignment updates each alert's enrichment data.
  for (const alert of alerts) {
    try {
      const lastReceived =
        typeof alert.lastReceived === "string"
          ? alert.lastReceived
          : alert.lastReceived.toISOString();
      await api.post(
        `/alerts/${encodeURIComponent(alert.fingerprint)}/assign/${encodeURIComponent(lastReceived)}`
      );
      succeeded.push(alert.fingerprint);
    } catch {
      failed.push(alert.fingerprint);
    }
  }

  return { succeeded, failed };
}
