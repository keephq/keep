import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { Table, Card, Button } from "@tremor/react";
import clsx from "clsx";
import { AlertsTableBody } from "@/widgets/alerts-table/ui/alerts-table-body";
import { AlertsCardsBody } from "@/widgets/alerts-table/ui/alerts-cards-body";
import { resolveTableGrouping } from "@/widgets/alerts-table/lib/alert-view-grouping";
import { AlertViewSelection } from "./AlertViewSelection";
import { useAlertView } from "@/entities/alerts/model/useAlertView";
import {
  AlertDto,
  AlertsQuery,
  reverseSeverityMapping,
  ViewedAlert,
} from "@/entities/alerts/model";
import {
  getCoreRowModel,
  useReactTable,
  getPaginationRowModel,
  ColumnDef,
  ColumnOrderState,
  VisibilityState,
  ColumnSizingState,
  getFilteredRowModel,
  SortingState,
  getSortedRowModel,
} from "@tanstack/react-table";
import { ListFormatOption } from "@/widgets/alerts-table/lib/alert-table-list-format";
import AlertsTableHeaders from "@/widgets/alerts-table/ui/alert-table-headers";
import { useLocalStorage } from "@/utils/hooks/useLocalStorage";
import {
  getColumnsIds,
  getOnlyVisibleCols,
  DEFAULT_COLS_VISIBILITY,
  DEFAULT_COLS,
  useAlertTableCols,
} from "@/widgets/alerts-table/lib/alert-table-utils";
import AlertActions from "@/widgets/alerts-table/ui/alert-actions";
import {
  AlertPresetManager,
  evalWithContext,
  type SectionByOption,
} from "@/features/presets/presets-manager";
import { severityMapping } from "@/entities/alerts/model";
import { AlertSidebar } from "@/features/alerts/alert-detail-sidebar";
import { useConfig } from "@/utils/hooks/useConfig";
import { FacetsPanelServerSide } from "@/features/filter/facet-panel-server-side";
import {
  EmptyStateCard,
  PageTitle,
  SeverityBorderIcon,
  UISeverity,
} from "@/shared/ui";
import { useUser } from "@/entities/users/model/useUser";
import { UserStatefulAvatar } from "@/entities/users/ui";
import { getStatusIcon, getStatusColor } from "@/shared/lib/status-utils";
import { Icon } from "@tremor/react";
import {
  BellIcon,
  BellSlashIcon,
  FunnelIcon,
  MagnifyingGlassIcon,
} from "@heroicons/react/24/outline";
import { FacetDto, Pagination } from "@/features/filter";
import { GroupingState, getGroupedRowModel } from "@tanstack/react-table";
import { v4 as uuidV4 } from "uuid";
import { FacetsConfig } from "@/features/filter/models";
import { TimeFormatOption } from "@/widgets/alerts-table/lib/alert-table-time-format";
import { PushAlertToServerModal } from "@/features/alerts/simulate-alert";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { GrTest } from "react-icons/gr";
import { PlusIcon } from "@heroicons/react/20/solid";
import { DynamicImageProviderIcon } from "@/components/ui";
import { useAlertRowStyle, useAlertTableTheme, useSeverityMapping } from "@/entities/alerts/model";
import { useIsShiftKeyHeld } from "@/features/keyboard-shortcuts";
import { SeverityMappingFacet } from "@/features/alerts/severity-mapping";
import SettingsSelection from "./SettingsSelection";
import EnhancedDateRangePickerV2, {
  AllTimeFrame,
} from "@/components/ui/DateRangePickerV2";
import { AlertsTableDataQuery } from "./useAlertsTableData";
import { useTimeframeState } from "@/components/ui/useTimeframeState";
import { PaginationState } from "@/features/filter/pagination";
import { useGroupExpansion } from "@/utils/hooks/useGroupExpansion";
import { usePresetColumnState } from "@/entities/presets/model";
import { isStaticPreset } from "@/entities/presets/model/constants";

// Columns every alerts table has, offered first in the Section by select.
// The severity field and a severity label are two different axes, so the
// field option says so in its label.
const BUILT_IN_SECTION_OPTIONS: SectionByOption[] = [
  { value: "severity", label: "Alert severity (field)" },
  { value: "status", label: "Status" },
  { value: "source", label: "Source" },
];

const AssigneeLabel = ({ email }: { email: string }) => {
  const user = useUser(email);
  return user?.name || email;
};

interface PresetTab {
  name: string;
  filter: string;
  id?: string;
}

interface Tab {
  name: string;
  filter: (alert: AlertDto) => boolean;
  id?: string;
}

interface Props {
  alerts: AlertDto[];
  initialFacets: FacetDto[];
  alertsTotalCount: number;
  columns: ColumnDef<AlertDto>[];
  isAsyncLoading?: boolean;
  presetName: string;
  presetId?: string;
  presetTabs?: PresetTab[];
  isRefreshAllowed?: boolean;
  isMenuColDisplayed?: boolean;
  facetsCel: string | null;
  facetsPanelRefreshToken: string | undefined;
  setDismissedModalAlert?: (alert: AlertDto[] | null) => void;
  mutateAlerts?: () => void;
  setRunWorkflowModalAlert?: (alert: AlertDto) => void;
  setDismissModalAlert?: (alert: AlertDto[] | null) => void;
  setChangeStatusAlert?: (alert: AlertDto) => void;
  onReload?: (query: AlertsQuery) => void;
  onQueryChange?: (query: AlertsTableDataQuery) => void;
}

export function AlertTableServerSide({
  alerts,
  alertsTotalCount,
  columns,
  initialFacets,
  isAsyncLoading = false,
  presetName,
  presetId,
  facetsCel,
  facetsPanelRefreshToken,
  isRefreshAllowed = true,
  setDismissedModalAlert,
  mutateAlerts,
  setRunWorkflowModalAlert,
  setDismissModalAlert,
  setChangeStatusAlert,
  onReload,
  onQueryChange,
}: Props) {
  const [clearFiltersToken, setClearFiltersToken] = useState<string | null>(
    null
  );
  const [tableGrouping, setTableGrouping] = useState<GroupingState>([]);
  const [alertView, setAlertView] = useAlertView(presetName);
  const isCardsView = alertView.view === "cards";

  // A stored section column may be gone: label columns exist only while some
  // loaded alert carries the label.
  const hasSectionColumn =
    alertView.sectionBy !== null &&
    columns.some((column) => column.id === alertView.sectionBy);

  // The identity must stay stable between renders: a new array every render
  // would rebuild the grouped rows each time.
  const grouping = useMemo(
    () => resolveTableGrouping(alertView, tableGrouping, hasSectionColumn),
    [alertView, tableGrouping, hasSectionColumn]
  );

  const [filterCel, setFilterCel] = useState<string | null>(null);
  const [mappingCel, setMappingCel] = useState<string>("");
  const [searchCel, setSearchCel] = useState<string | null>(null);

  const alertsQueryRef = useRef<AlertsQuery | null>(null);
  const [rowStyle] = useAlertRowStyle();
  
  // Check if this is a static preset that should never use backend
  const isStatic = isStaticPreset(presetId, presetName);

  // Use the unified column state hook that handles both local storage and backend
  const {
    columnVisibility,
    columnOrder,
    columnRenameMapping,
    columnTimeFormats,
    columnListFormats,
    setColumnTimeFormats,
    setColumnListFormats,
    setColumnOrder,
    setColumnVisibility,
    setColumnRenameMapping,
    updateMultipleColumnConfigs,
    useBackend,
    isLoading: isColumnConfigLoading,
  } = usePresetColumnState({
    presetName,
    presetId,
    // Only use backend for non-static presets with valid IDs
    useBackend: !isStatic && !!presetId,
  });
  
  const a11yContainerRef = useRef<HTMLDivElement | null>(null);
  const { data: configData } = useConfig();
  const noisyAlertsEnabled = configData?.NOISY_ALERTS_ENABLED;
  const { theme } = useAlertTableTheme();
  const { severityMapping: severityMappingConfig } = useSeverityMapping();
  const [timeFrame, setTimeFrame] = useTimeframeState({
    enableQueryParams: true,
    defaultTimeframe: {
      type: "all-time",
      isPaused: false,
    } as AllTimeFrame,
  });

  const columnsIds = getColumnsIds(columns);

  const [columnSizing, setColumnSizing] = useLocalStorage<ColumnSizingState>(
    "table-sizes",
    {}
  );

  const [sorting, setSorting] = useState<SortingState>(
    noisyAlertsEnabled ? [{ id: "noise", desc: true }] : []
  );
  const [paginationState, setPaginationState] = useState<PaginationState>({
    limit: rowStyle == "relaxed" ? 20 : 50,
    offset: 0,
  });
  const paginationStateRef = useRef(paginationState);
  paginationStateRef.current = paginationState;

  const [, setViewedAlerts] = useLocalStorage<ViewedAlert[]>(
    `viewed-alerts-${presetName}`,
    []
  );
  const [lastViewedAlert, setLastViewedAlert] = useState<string | null>(null);

  useEffect(
    function whenQueryChange() {
      if (filterCel === null || searchCel === null || timeFrame === null) {
        return;
      }

      if (onQueryChange) {
        const combinedFilterCel = [filterCel, mappingCel]
          .filter(Boolean)
          .join(" && ");
        const query: AlertsTableDataQuery = {
          filterCel: combinedFilterCel,
          searchCel: searchCel,
          timeFrame: timeFrame,
          limit: paginationState.limit,
          offset: paginationState.offset,
          sortOptions: sorting.map((s) => ({
            sortBy: s.id,
            sortDirection: s.desc ? "DESC" : "ASC",
          })),
        };
        onQueryChange(query);
      }
    },
    [filterCel, mappingCel, searchCel, paginationState, sorting, timeFrame, onQueryChange]
  );

  const [selectedAlert, setSelectedAlert] = useState<AlertDto | null>(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isIncidentSelectorOpen, setIsIncidentSelectorOpen] =
    useState<boolean>(false);

  const leftPinnedColumns = noisyAlertsEnabled
    ? ["severity", "checkbox", "status", "source", "noise"]
    : ["severity", "checkbox", "status", "source"];

  const isShiftPressed = useIsShiftKeyHeld();

  const table = useReactTable({
    getRowId: (row) => row.fingerprint,
    data: alerts,
    columns: columns,
    state: {
      columnVisibility: getOnlyVisibleCols(columnVisibility, columnsIds),
      columnOrder: columnOrder,
      columnSizing: columnSizing,
      columnPinning: {
        left: leftPinnedColumns,
        right: ["alertMenu"],
      },
      sorting: sorting,
      grouping: grouping,
    },
    meta: {
      columnTimeFormats: columnTimeFormats,
      setColumnTimeFormats: setColumnTimeFormats,
    },
    enableGrouping: true,
    manualSorting: true,
    onSortingChange: setSorting,
    getSortedRowModel: getSortedRowModel(),
    globalFilterFn: ({ original }, _id, value) => {
      return evalWithContext(original, value);
    },
    getGroupedRowModel: getGroupedRowModel(),
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    onColumnSizingChange: setColumnSizing,
    enableColumnPinning: true,
    columnResizeMode: "onChange",
    autoResetPageIndex: false,
    enableGlobalFilter: true,
    enableSorting: true,
    manualPagination: true,
    onGroupingChange: setTableGrouping,
    isMultiSortEvent: () => isShiftPressed,
  });

  // When filterCel or searchCel changes, we need to reset pagination state offset to 0
  useEffect(
    () =>
      setPaginationState({
        ...paginationStateRef.current,
        offset: 0,
      }),
    [filterCel, mappingCel, searchCel, setPaginationState]
  );

  const selectedAlertsFingerprints = Object.keys(table.getState().rowSelection);

  let showSkeleton = isAsyncLoading;
  const isTableEmpty = table.getPageCount() === 0;
  const showFilterEmptyState = isTableEmpty && !!filterCel;
  const showSearchEmptyState =
    isTableEmpty && !!searchCel && !showFilterEmptyState;

  const handleRowClick = (alert: AlertDto) => {
    // if presetName is alert-history, do not open sidebar
    if (presetName === "alert-history") {
      return;
    }

    const selection = window.getSelection();
    if (selection && selection.toString().length > 0) {
      return; // Don't open sidebar if text is selected
    }

    // Update viewed alerts
    setViewedAlerts((prev) => {
      const newViewedAlerts = prev.filter(
        (a) => a.fingerprint !== alert.fingerprint
      );
      return [
        ...newViewedAlerts,
        {
          fingerprint: alert.fingerprint,
          viewedAt: new Date().toISOString(),
        },
      ];
    });

    setLastViewedAlert(alert.fingerprint);
    setSelectedAlert(alert);
    setIsSidebarOpen(true);
  };

  const facetsConfig: FacetsConfig = useMemo(() => {
    return {
      ["Severity"]: {
        canHitEmptyState: true,
        renderOptionLabel: (facetOption) => {
          const label =
            severityMapping[Number(facetOption.display_name)] ||
            facetOption.display_name;
          return <span className="capitalize">{label}</span>;
        },
        renderOptionIcon: (facetOption) => (
          <SeverityBorderIcon
            severity={
              (severityMapping[Number(facetOption.display_name)] ||
                facetOption.display_name) as UISeverity
            }
          />
        ),
        sortCallback: (facetOption) =>
          reverseSeverityMapping[facetOption.value] || 100, // if status is not in the mapping, it should be at the end
      },
      ["Status"]: {
        canHitEmptyState: true,
        renderOptionIcon: (facetOption) => (
          <Icon
            icon={getStatusIcon(facetOption.display_name)}
            size="sm"
            color={getStatusColor(facetOption.display_name)}
            className="!p-0"
          />
        ),
      },
      ["Source"]: {
        renderOptionIcon: (facetOption) => {
          if (facetOption.display_name === "None") {
            return;
          }

          return (
            <DynamicImageProviderIcon
              className="inline-block"
              alt={facetOption.display_name}
              height={16}
              width={16}
              providerType={facetOption.display_name}
              title={facetOption.display_name}
              src={`/icons/${facetOption.display_name}-icon.png`}
            />
          );
        },
      },
      ["Assignee"]: {
        renderOptionIcon: (facetOption) => (
          <UserStatefulAvatar email={facetOption.display_name} size="xs" />
        ),
        renderOptionLabel: (facetOption) => {
          if (facetOption.display_name === "null") {
            return "Not assigned";
          }
          return <AssigneeLabel email={facetOption.display_name} />;
        },
      },
      ["Dismissed"]: {
        renderOptionLabel: (facetOption) =>
          facetOption.display_name.toLocaleLowerCase() === "true"
            ? "Dismissed"
            : "Not dismissed",
        renderOptionIcon: (facetOption) => (
          <Icon
            icon={
              facetOption.display_name.toLocaleLowerCase() === "true"
                ? BellSlashIcon
                : BellIcon
            }
            size="sm"
            className="text-gray-600 !p-0"
          />
        ),
      },
    };
  }, []);

  const [isCreateIncidentWithAIOpen, setIsCreateIncidentWithAIOpen] =
    useState<boolean>(false);
  const router = useRouter();
  const pathname = usePathname();
  // handle "create incident with AI from last 25 alerts" if ?createIncidentsFromLastAlerts=25
  const searchParams = useSearchParams();
  useEffect(() => {
    const lastAlertsCount = searchParams.get("createIncidentsFromLastAlerts");
    const lastAlertsNumber = lastAlertsCount
      ? parseInt(lastAlertsCount)
      : undefined;
    if (!lastAlertsNumber) {
      return;
    }
    // The table mounts before the first page arrives, so wait for it:
    // reading the parameter now would select nothing and drop it from the
    // URL. The effect runs again when alerts.length changes. An empty feed
    // keeps the parameter and the modal closed.
    if (alerts.length === 0) {
      return;
    }

    // The core row model holds one row per alert of the current server page,
    // in server order, independent of grouping; sorting and pagination are
    // manual (manualSorting, manualPagination), so the rows keep the order
    // the API returned. The grouped row model would hand out sections here:
    // slice(-N) over it picks group representatives instead of the last N
    // alerts.
    const lastAlerts = table.getCoreRowModel().rows.slice(-lastAlertsNumber);
    const alertsFingerprints = lastAlerts.map(
      (alert) => alert.original.fingerprint
    );

    table.setRowSelection(
      alertsFingerprints.reduce(
        (acc, fingerprint) => {
          acc[fingerprint] = true;
          return acc;
        },
        {} as Record<string, boolean>
      )
    );
    const searchParamsWithoutCreateIncidentsFromLastAlerts =
      new URLSearchParams(searchParams);
    searchParamsWithoutCreateIncidentsFromLastAlerts.delete(
      "createIncidentsFromLastAlerts"
    );
    setIsCreateIncidentWithAIOpen(true);
    // todo: remove searchParams after reading
    router.replace(
      pathname +
        "?" +
        searchParamsWithoutCreateIncidentsFromLastAlerts.toString()
    );
    // call create incident with AI from last 25 alerts
    // api/incidents?createIncidentsFromLastAlerts=25
  }, [alerts.length, searchParams, table]);

  //

  const [modalOpen, setModalOpen] = useState(false);

  const handleModalClose = () => setModalOpen(false);
  const handleModalOpen = () => setModalOpen(true);

  // Group expansion state, scoped to the view and the grouping axis: another
  // Section by or a switch between Table and Cards starts from all sections
  // expanded. Within one scope a collapsed section stays collapsed while it
  // is unmounted (filter, page change). The Table view gets no scope, so its
  // own grouping keeps the original accumulate-forever behavior.
  const groupExpansionState = useGroupExpansion(
    true,
    isCardsView ? `cards:${grouping.join(",")}` : null
  );
  const { toggleAll, areAllGroupsExpanded } = groupExpansionState;

  // Check if grouping is active
  const isGroupingActive = grouping.length > 0;

  const sectionByOptions = useMemo(() => {
    const labelKeys = Array.from(
      new Set(alerts.flatMap((alert) => Object.keys(alert.labels ?? {})))
    ).sort();
    const options: SectionByOption[] = [
      ...BUILT_IN_SECTION_OPTIONS,
      ...labelKeys.map((key) => ({
        value: `labels.${key}`,
        label: `Label: ${key}`,
      })),
    ];
    // A stored column can be absent from the loaded alerts; keep it listed
    // so the user can change it. Nothing is known about such a column, so
    // it shows its raw id.
    const { sectionBy } = alertView;
    if (
      sectionBy !== null &&
      !options.some((option) => option.value === sectionBy)
    ) {
      options.push({ value: sectionBy, label: sectionBy });
    }
    return options;
  }, [alerts, alertView]);

  // Unified functions for column operations that handle both local and backend updates
  const handleColumnOrderChange = useCallback(
    (newOrder: ColumnOrderState) => {
      if (useBackend) {
        // For backend presets, preserve ALL column configuration
        updateMultipleColumnConfigs({ 
          columnOrder: newOrder,
          columnVisibility: columnVisibility,
          columnRenameMapping: columnRenameMapping,
          columnTimeFormats: columnTimeFormats,
          columnListFormats: columnListFormats,
        });
      } else {
        // For local presets, use direct setter
        setColumnOrder(newOrder);
      }
    },
    [
      useBackend,
      updateMultipleColumnConfigs,
      setColumnOrder,
      columnVisibility,
      columnRenameMapping,
      columnTimeFormats,
      columnListFormats,
    ]
  );

  const handleColumnVisibilityChange = useCallback(
    (newVisibility: VisibilityState) => {
      if (useBackend) {
        // For backend presets, preserve ALL column configuration
        updateMultipleColumnConfigs({ 
          columnVisibility: newVisibility,
          columnOrder: columnOrder,
          columnRenameMapping: columnRenameMapping,
          columnTimeFormats: columnTimeFormats,
          columnListFormats: columnListFormats,
        });
      } else {
        // For local presets, use direct setter
        setColumnVisibility(newVisibility);
      }
    },
    [
      useBackend,
      updateMultipleColumnConfigs,
      setColumnVisibility,
      columnOrder,
      columnRenameMapping,
      columnTimeFormats,
      columnListFormats,
    ]
  );

  function renderTable() {
    if (
      !showSkeleton &&
      table.getPageCount() === 0 &&
      !showFilterEmptyState &&
      !showSearchEmptyState
    ) {
      return (
        <>
          <div className="flex-1 flex items-center w-full">
            <div className="flex flex-col justify-center items-center w-full p-4">
              <EmptyStateCard
                noCard
                title="No Alerts to Display"
                description="Connect a data source to start receiving alerts, or simulate an alert to test the platform"
              >
                <div className="flex gap-2 justify-center">
                  <Button
                    color="orange"
                    icon={GrTest}
                    variant="secondary"
                    onClick={handleModalOpen}
                  >
                    Simulate Alert
                  </Button>
                  <Button
                    icon={PlusIcon}
                    color="orange"
                    variant="primary"
                    onClick={() => {
                      router.push("/providers?labels=alert");
                    }}
                  >
                    Connect Data Source
                  </Button>
                </div>
              </EmptyStateCard>
            </div>
          </div>
          <PushAlertToServerModal
            isOpen={modalOpen}
            handleClose={handleModalClose}
            presetName={presetName}
          />
        </>
      );
    }
    if (!showSkeleton) {
      if (showFilterEmptyState) {
        return (
          <>
            <div className="flex-1 flex items-center h-full w-full">
              <div className="flex flex-col justify-center items-center w-full p-4">
                <EmptyStateCard
                  noCard
                  title="No Alerts Matching Your Filter"
                  description="Reset filter to see all alerts"
                  icon={FunnelIcon}
                >
                  <Button
                    color="orange"
                    variant="secondary"
                    onClick={() => setClearFiltersToken(uuidV4())}
                  >
                    Reset filter
                  </Button>
                </EmptyStateCard>
              </div>
            </div>
          </>
        );
      }

      if (showSearchEmptyState) {
        return (
          <>
            <div className="flex-1 flex items-center h-full w-full">
              <div className="flex flex-col justify-center items-center w-full p-4">
                <EmptyStateCard
                  noCard
                  title="No Alerts Matching Your CEL Query"
                  description="Check your CEL query and try again"
                  icon={MagnifyingGlassIcon}
                />
              </div>
            </div>
          </>
        );
      }
    }
    if (isCardsView) {
      return (
        <AlertsCardsBody
          table={table}
          showSkeleton={showSkeleton}
          pageSize={paginationState.limit}
          lastViewedAlert={lastViewedAlert}
          onRowClick={handleRowClick}
          groupExpansionState={groupExpansionState}
        />
      );
    }
    return (
      <Table
        className="[&>table]:table-fixed [&>table]:w-full"
        data-testid="alerts-table"
      >
        <AlertsTableHeaders
          columns={columns}
          table={table}
          presetName={presetName}
          a11yContainerRef={a11yContainerRef}
          columnTimeFormats={columnTimeFormats}
          setColumnTimeFormats={setColumnTimeFormats}
          columnListFormats={columnListFormats}
          setColumnListFormats={setColumnListFormats}
          columnOrder={columnOrder}
          setColumnOrder={handleColumnOrderChange}
          columnVisibility={columnVisibility}
          setColumnVisibility={handleColumnVisibilityChange}
          columnRenameMapping={columnRenameMapping}
          setColumnRenameMapping={setColumnRenameMapping}
        />
        <AlertsTableBody
          table={table}
          showSkeleton={showSkeleton}
          pageSize={paginationState.limit}
          theme={theme}
          lastViewedAlert={lastViewedAlert}
          onRowClick={handleRowClick}
          presetName={presetName}
          groupExpansionState={groupExpansionState}
        />
      </Table>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex-none">
        <div className="flex justify-between">
          <span data-testid="preset-page-title">
            <PageTitle className="capitalize inline">{presetName}</PageTitle>
          </span>
          <div className="grid grid-cols-[auto_auto] grid-rows-[auto_auto] gap-4">
            {timeFrame && (
              <EnhancedDateRangePickerV2
                timeFrame={timeFrame}
                setTimeFrame={setTimeFrame}
                hasPlay={true}
                hasRewind={false}
                hasForward={false}
                hasZoomOut={false}
                enableYearNavigation
              />
            )}

            <div className="flex items-center gap-1">
              <AlertViewSelection
                view={alertView.view}
                onChange={(view) => setAlertView({ ...alertView, view })}
              />
              <SettingsSelection
                table={table}
                presetName={presetName}
                presetId={presetId}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Make actions/presets section fixed height */}
      <div className="h-14 flex-none">
        {selectedAlertsFingerprints.length ? (
          <AlertActions
            selectedAlertsFingerprints={selectedAlertsFingerprints}
            table={table}
            clearRowSelection={table.resetRowSelection}
            setDismissModalAlert={setDismissedModalAlert}
            mutateAlerts={mutateAlerts}
            setIsIncidentSelectorOpen={setIsIncidentSelectorOpen}
            isIncidentSelectorOpen={isIncidentSelectorOpen}
            setIsCreateIncidentWithAIOpen={setIsCreateIncidentWithAIOpen}
            isCreateIncidentWithAIOpen={isCreateIncidentWithAIOpen}
          />
        ) : (
          <AlertPresetManager
            presetName={presetName}
            onCelChanges={setSearchCel}
            table={table}
            isGroupingActive={isGroupingActive}
            onToggleAllGroups={toggleAll}
            areAllGroupsExpanded={areAllGroupsExpanded}
            sectionBy={
              isCardsView
                ? {
                    value: alertView.sectionBy,
                    options: sectionByOptions,
                    onChange: (sectionBy) =>
                      setAlertView({ ...alertView, sectionBy }),
                  }
                : undefined
            }
          />
        )}
      </div>

      <div className="pb-4">
        <div className="flex gap-4">
          {/* Facets sidebar */}
          <div className="w-33 min-w-[12rem] overflow-y-auto">
            <SeverityMappingFacet
              config={severityMappingConfig}
              onCelChange={setMappingCel}
            />
            <FacetsPanelServerSide
              usePropertyPathsSuggestions={true}
              entityName={"alerts"}
              facetOptionsCel={facetsCel}
              clearFiltersToken={clearFiltersToken}
              initialFacetsData={{ facets: initialFacets, facetOptions: null }}
              facetsConfig={facetsConfig}
              onCelChange={setFilterCel}
              revalidationToken={facetsPanelRefreshToken}
              isSilentReloading={isAsyncLoading}
            />
          </div>

          {/* Table section */}
          <div className="flex-1 flex flex-col min-w-0 gap-4">
            {/* A scroll container here would break the sticky section headers of the cards view. */}
            <Card
              data-testid="alerts-container"
              className={clsx(
                "flex-1 flex flex-col p-0",
                isCardsView ? "overflow-x-clip" : "overflow-x-auto"
              )}
            >
              <div className="flex-1 flex flex-col">
                <div ref={a11yContainerRef} className="sr-only" />

                {/* Make table wrapper scrollable */}
                <div
                  data-testid="alerts-table"
                  className={clsx("flex-1", isCardsView && "p-3")}
                >
                  {renderTable()}
                </div>
              </div>
            </Card>
            {/* Pagination footer - fixed height */}
            <div className="h-16 flex-none">
              <Pagination
                totalCount={alertsTotalCount}
                isRefreshing={isAsyncLoading}
                isRefreshAllowed={isRefreshAllowed}
                state={paginationState}
                onStateChange={setPaginationState}
                onRefresh={() =>
                  onReload && onReload(alertsQueryRef.current as AlertsQuery)
                }
              />
            </div>
          </div>
        </div>
      </div>

      <AlertSidebar
        isOpen={isSidebarOpen}
        toggle={() => setIsSidebarOpen(false)}
        alert={selectedAlert}
        setRunWorkflowModalAlert={setRunWorkflowModalAlert}
        setDismissModalAlert={setDismissModalAlert}
        setChangeStatusAlert={setChangeStatusAlert}
        setIsIncidentSelectorOpen={() => {
          if (selectedAlert) {
            // The incident modal correlates exactly the selected rows, so the
            // selection must be only the alert opened in the sidebar. Row ids
            // are fingerprints (getRowId), and setRowSelection resolves them
            // in the core row model: with sections active the top-level rows
            // are groups, so searching getRowModel().rows would miss non-first
            // alerts of a section or select the whole group.
            table.setRowSelection({ [selectedAlert.fingerprint]: true });
            setIsIncidentSelectorOpen(true);
          }
        }}
      />
    </div>
  );
}
