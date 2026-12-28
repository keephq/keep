"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { type AlertDto, type AlertsQuery } from "@/entities/alerts/model";
import { usePresets, type Preset } from "@/entities/presets/model";
import { AlertHistoryModal } from "@/features/alerts/alert-history";
import { AlertAssignTicketModal } from "@/features/alerts/alert-assign-ticket";
import { AlertNoteModal } from "@/features/alerts/alert-note";
import { AlertCommentsModal } from "@/features/alerts/alert-comments";
import { AlertMethodModal } from "@/features/alerts/alert-call-provider-method";
import { ManualRunWorkflowModal } from "@/features/workflows/manual-run-workflow";
import { AlertDismissModal } from "@/features/alerts/dismiss-alert";
import { ViewAlertModal } from "@/features/alerts/view-raw-alert";
import { AlertChangeStatusModal } from "@/features/alerts/alert-change-status";
import { EnrichAlertSidePanel } from "@/features/alerts/enrich-alert";
import { FacetDto } from "@/features/filter";
import { useApi } from "@/shared/lib/hooks/useApi";
import { KeepLoader, showErrorToast } from "@/shared/ui";
import NotFound from "@/app/(keep)/not-found";
import AlertTableTabPanelServerSide from "./alert-table-tab-panel-server-side";
import { useProviders } from "@/utils/hooks/useProviders";
import {
  useAlertsTableData,
  AlertsTableDataQuery,
} from "@/widgets/alerts-table/ui/useAlertsTableData";

const defaultPresets: Preset[] = [
  {
    id: "11111111-1111-1111-1111-111111111111", // FEED_PRESET_ID
    name: "feed",
    options: [],
    is_private: false,
    is_noisy: false,
    alerts_count: 0,
    should_do_noise_now: false,
    tags: [],
    counter_shows_firing_only: false,
  },
];

type AlertsProps = {
  initialFacets: FacetDto[];
  presetName: string;
};

export default function Alerts({ presetName, initialFacets }: AlertsProps) {
  const api = useApi();
  const [alertsQueryState, setAlertsQueryState] = useState<
    AlertsQuery | undefined
  >();
  const [alertsTableDataQuery, setAlertsTableDataQuery] =
    useState<AlertsTableDataQuery>();
  const { data: providersData = { installed_providers: [] } } = useProviders();
  const router = useRouter();

  const ticketingProviders = useMemo(
    () =>
      providersData.installed_providers.filter((provider) =>
        provider.tags.includes("ticketing")
      ),
    [providersData.installed_providers]
  );

  const pathname = usePathname();
  const searchParams = useSearchParams();
  // hooks for the note and ticket modals
  const [noteModalAlert, setNoteModalAlert] = useState<AlertDto | null>();
  const [commentsModalAlert, setCommentsModalAlert] =
    useState<AlertDto | null>();
  const [ticketModalAlert, setTicketModalAlert] = useState<AlertDto | null>();
  const [runWorkflowModalAlert, setRunWorkflowModalAlert] =
    useState<AlertDto | null>();
  const [dismissModalAlert, setDismissModalAlert] = useState<
    AlertDto[] | null
  >();
  const [changeStatusAlert, setChangeStatusAlert] = useState<AlertDto | null>();
  const [viewAlertModal, setViewAlertModal] = useState<AlertDto | null>();
  const [viewEnrichAlertModal, setEnrichAlertModal] =
    useState<AlertDto | null>();
  const [isEnrichSidebarOpen, setIsEnrichSidebarOpen] = useState(false);
  const { dynamicPresets: savedPresets = [], isLoading: _isPresetsLoading } =
    usePresets({
      revalidateOnFocus: false,
    });
  const isPresetsLoading = _isPresetsLoading || !api.isReady();
  const presets = [...defaultPresets, ...savedPresets] as const;

  const selectedPreset = presets.find(
    (preset) => preset.name.toLowerCase() === decodeURIComponent(presetName)
  );

  const {
    alerts,
    alertsLoading,
    mutateAlerts,
    alertsError: alertsError,
    totalCount,
    facetsCel,
    facetsPanelRefreshToken,
  } = useAlertsTableData(alertsTableDataQuery);

  // Track which fingerprint has already been resolved so that a background
  // alerts re-fetch (polling / WebSocket) doesn't fire "not found" after the
  // modal was successfully opened.
  const resolvedFingerprintRef = useRef<string | null>(null);

  useEffect(() => {
    const fingerprint = searchParams?.get("alertPayloadFingerprint");
    const enrich = searchParams?.get("enrich");

    // Reset when the user navigates to a different fingerprint.
    if (fingerprint !== resolvedFingerprintRef.current) {
      resolvedFingerprintRef.current = null;
    }

    // Only act once data is actually settled: either we have alerts to search
    // through, or the backend confirmed there are zero results (totalCount === 0).
    // This guards against a 3-render cascade in useLastAlerts where `alerts`
    // briefly equals [] while `isLoading` is already false but the React state
    // carrying the actual results hasn't been flushed yet.
    const dataSettled = alerts && !alertsLoading && (alerts.length > 0 || totalCount === 0);

    if (fingerprint && enrich && dataSettled) {
      const alert = alerts?.find((alert) => alert.fingerprint === fingerprint);
      if (alert) {
        resolvedFingerprintRef.current = fingerprint;
        setEnrichAlertModal(alert);
        setIsEnrichSidebarOpen(true);
      } else if (!resolvedFingerprintRef.current) {
        showErrorToast(null, "Alert fingerprint not found");
        resetUrlAfterModal();
      }
    } else if (fingerprint && dataSettled) {
      const alert = alerts?.find((alert) => alert.fingerprint === fingerprint);
      if (alert) {
        resolvedFingerprintRef.current = fingerprint;
        setViewAlertModal(alert);
      } else if (!resolvedFingerprintRef.current) {
        showErrorToast(null, "Alert fingerprint not found");
        resetUrlAfterModal();
      }
    } else if (alerts && !alertsLoading) {
      resolvedFingerprintRef.current = null;
      setViewAlertModal(null);
      setEnrichAlertModal(null);
      setIsEnrichSidebarOpen(false);
    }
  }, [searchParams, alerts, alertsLoading, totalCount]);

  const alertsQueryStateRef = useRef(alertsQueryState);

  const reloadAlerts = useCallback(
    (alertsQuery: AlertsQuery) => {
      // if the query is the same as the last one, just refetch
      if (
        JSON.stringify(alertsQuery) ===
        JSON.stringify(alertsQueryStateRef.current)
      ) {
        mutateAlerts();
        return;
      }

      // if the query is different, update the state
      setAlertsQueryState(alertsQuery);
      alertsQueryStateRef.current = alertsQuery;
    },
    [setAlertsQueryState]
  );

  const resetUrlAfterModal = useCallback(() => {
    const currentParams = new URLSearchParams(searchParams?.toString() ?? "");
    Array.from(currentParams.keys())
      .filter((paramKey) => paramKey !== "cel")
      .forEach((paramKey) => currentParams.delete(paramKey));
    const url = currentParams.toString()
      ? `${pathname}?${currentParams.toString()}`
      : pathname;

    router.replace(url);
  }, [router, pathname, searchParams]);

  // if we don't have presets data yet, just show loading
  if (!selectedPreset && isPresetsLoading) {
    return <KeepLoader />;
  }

  // if we have an error, throw it, error.tsx will catch it
  if (alertsError) {
    throw alertsError;
  }

  if (!selectedPreset) {
    return <NotFound />;
  }

  return (
    <>
      <AlertTableTabPanelServerSide
        initialFacets={initialFacets}
        key={selectedPreset.name}
        facetsPanelRefreshToken={facetsPanelRefreshToken}
        preset={selectedPreset}
        alerts={alerts || []}
        alertsTotalCount={totalCount}
        facetsCel={facetsCel}
        isAsyncLoading={alertsLoading}
        setTicketModalAlert={setTicketModalAlert}
        setNoteModalAlert={setNoteModalAlert}
        setCommentsModalAlert={setCommentsModalAlert}
        setRunWorkflowModalAlert={setRunWorkflowModalAlert}
        setDismissModalAlert={setDismissModalAlert}
        setChangeStatusAlert={setChangeStatusAlert}
        mutateAlerts={mutateAlerts}
        onReload={reloadAlerts}
        onQueryChange={setAlertsTableDataQuery}
      />
      <AlertHistoryModal
        alerts={alerts || []}
        presetName={selectedPreset.name}
        onClose={resetUrlAfterModal}
      />
      <AlertDismissModal
        alert={dismissModalAlert}
        preset={selectedPreset.name}
        handleClose={() => setDismissModalAlert(null)}
      />
      <AlertChangeStatusModal
        alert={changeStatusAlert}
        presetName={selectedPreset.name}
        handleClose={() => setChangeStatusAlert(null)}
      />
      <AlertMethodModal
        alerts={alerts || []}
        presetName={selectedPreset.name}
      />
      <AlertAssignTicketModal
        handleClose={() => setTicketModalAlert(null)}
        ticketingProviders={ticketingProviders}
        alert={ticketModalAlert ?? null}
      />
      <AlertNoteModal
        handleClose={() => setNoteModalAlert(null)}
        alert={noteModalAlert ?? null}
      />
      <AlertCommentsModal
        handleClose={() => setCommentsModalAlert(null)}
        alert={commentsModalAlert ?? null}
      />
      <ManualRunWorkflowModal
        alert={runWorkflowModalAlert}
        onClose={() => setRunWorkflowModalAlert(null)}
      />
      <ViewAlertModal
        alert={viewAlertModal}
        handleClose={() => resetUrlAfterModal()}
        mutate={mutateAlerts}
      />
      <EnrichAlertSidePanel
        alert={viewEnrichAlertModal}
        isOpen={isEnrichSidebarOpen}
        handleClose={() => {
          setIsEnrichSidebarOpen(false);
          resetUrlAfterModal();
        }}
        mutate={mutateAlerts}
      />
    </>
  );
}
