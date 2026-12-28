import { FacetDto } from "@/features/filter";
import { AlertTableServerSide } from "@/widgets/alerts-table/ui/alert-table-server-side";
import { useAlertTableCols } from "@/widgets/alerts-table/lib/alert-table-utils";
import { usePresetColumnState } from "@/entities/presets/model";
import { isStaticPreset } from "@/entities/presets/model/constants";
import {
  AlertDto,
  AlertKnownKeys,
  AlertsQuery,
  getTabsFromPreset,
} from "@/entities/alerts/model";
import { Preset } from "@/entities/presets/model/types";
import { AlertsTableDataQuery } from "@/widgets/alerts-table/ui/useAlertsTableData";

interface Props {
  initialFacets: FacetDto[];
  alerts: AlertDto[];
  alertsTotalCount: number;
  facetsCel: string | null;
  facetsPanelRefreshToken: string | undefined;
  preset: Preset;
  isAsyncLoading: boolean;
  setTicketModalAlert: (alert: AlertDto | null) => void;
  setNoteModalAlert: (alert: AlertDto | null) => void;
  setCommentsModalAlert: (alert: AlertDto | null) => void;
  setRunWorkflowModalAlert: (alert: AlertDto | null) => void;
  setDismissModalAlert: (alert: AlertDto[] | null) => void;
  setChangeStatusAlert: (alert: AlertDto | null) => void;
  mutateAlerts: () => void;
  onReload?: (query: AlertsQuery) => void;
  onQueryChange?: (query: AlertsTableDataQuery) => void;
}

export default function AlertTableTabPanelServerSide({
  initialFacets,
  alerts,
  alertsTotalCount,
  preset,
  facetsCel,
  facetsPanelRefreshToken,
  isAsyncLoading,
  setTicketModalAlert,
  setNoteModalAlert,
  setCommentsModalAlert,
  setRunWorkflowModalAlert,
  setDismissModalAlert,
  setChangeStatusAlert,
  mutateAlerts,
  onReload,
  onQueryChange,
}: Props) {
  const additionalColsToGenerate = [
    ...new Set(
      alerts?.flatMap((alert) => {
        const keys = Object.keys(alert).filter(
          (key) => !AlertKnownKeys.includes(key)
        );
        return keys.flatMap((key) => {
          if (
            typeof alert[key as keyof AlertDto] === "object" &&
            alert[key as keyof AlertDto] !== null
          ) {
            return Object.keys(alert[key as keyof AlertDto] as object).map(
              (subKey) => `${key}.${subKey}`
            );
          }
          return key;
        });
      }) || []
    ),
  ];

  // Column settings for the preset: local storage for static presets (Feed,
  // Deleted, ...), the server-side column configuration for user-created
  // groups. The table widget below calls the same hook; both calls share the
  // SWR key /preset/{id}/column-config, so a PUT from the header menu
  // re-renders the cells here as well.
  const isStatic = isStaticPreset(preset.id, preset.name);
  const { columnTimeFormats, columnListFormats, columnRenameMapping } =
    usePresetColumnState({
      presetName: preset.name,
      presetId: preset.id,
      useBackend: !isStatic && !!preset.id,
    });

  const alertTableColumns = useAlertTableCols({
    additionalColsToGenerate: additionalColsToGenerate,
    isCheckboxDisplayed:
      preset.name !== "deleted" && preset.name !== "dismissed",
    isMenuDisplayed: true,
    setTicketModalAlert: setTicketModalAlert,
    setNoteModalAlert: setNoteModalAlert,
    setCommentsModalAlert: setCommentsModalAlert,
    setRunWorkflowModalAlert: setRunWorkflowModalAlert,
    setDismissModalAlert: setDismissModalAlert,
    setChangeStatusAlert: setChangeStatusAlert,
    presetName: preset.name,
    presetNoisy: preset.is_noisy,
    columnTimeFormats,
    columnListFormats,
    columnRenameMapping,
  });

  const presetTabs = getTabsFromPreset(preset);

  return (
    <AlertTableServerSide
      facetsCel={facetsCel}
      facetsPanelRefreshToken={facetsPanelRefreshToken}
      initialFacets={initialFacets}
      alerts={alerts}
      alertsTotalCount={alertsTotalCount}
      columns={alertTableColumns}
      setDismissedModalAlert={setDismissModalAlert}
      isAsyncLoading={isAsyncLoading}
      presetName={preset.name}
      presetId={preset.id}
      presetTabs={presetTabs}
      mutateAlerts={mutateAlerts}
      setRunWorkflowModalAlert={setRunWorkflowModalAlert}
      setDismissModalAlert={setDismissModalAlert}
      setChangeStatusAlert={setChangeStatusAlert}
      setCommentsModalAlert={setCommentsModalAlert}
      onReload={onReload}
      onQueryChange={onQueryChange}
    />
  );
}
