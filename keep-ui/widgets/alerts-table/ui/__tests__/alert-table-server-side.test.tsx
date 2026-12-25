/**
 * Integration-style tests for the view switch of AlertTableServerSide:
 * the Table/Cards toggle next to the table settings, the per-preset storage
 * of the view, and the Cards sections driven by the table grouping model.
 */
import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { AlertDto } from "@/entities/alerts/model";
import { Severity, Status } from "@/entities/alerts/model/types";
import { useAlertTableCols } from "@/widgets/alerts-table/lib/alert-table-utils";
import { AlertTableServerSide } from "@/widgets/alerts-table/ui/alert-table-server-side";
import { AlertSidebar } from "@/features/alerts/alert-detail-sidebar";

// Records the options object of every useReactTable call of the component
// under test, so the tests can pin the identity of state.grouping across
// renders and reach the onGroupingChange setter the way the table does.
const mockUseReactTableCalls: Array<Record<string, any>> = [];

jest.mock("@tanstack/react-table", () => {
  const actual = jest.requireActual("@tanstack/react-table");
  return {
    ...actual,
    useReactTable: (options: Record<string, any>) => {
      mockUseReactTableCalls.push(options);
      return actual.useReactTable(options);
    },
  };
});

jest.mock("@/utils/hooks/useProviders", () => ({
  useProviders: jest.fn(() => ({ data: undefined })),
}));
jest.mock("@/utils/hooks/useExpandedRows", () => ({
  useExpandedRows: jest.fn(() => ({ isRowExpanded: () => false })),
}));
// The real DynamicImageProviderIcon needs useProviderImages -> useApiUrl,
// which the global useConfig mock does not provide, so it breaks in jsdom.
// Keep the rest of the barrel real.
jest.mock("@/components/ui", () => ({
  ...jest.requireActual("@/components/ui"),
  DynamicImageProviderIcon: (props: any) => (
    <img data-testid="provider-icon" alt={props.alt} title={props.title} />
  ),
}));
jest.mock("@/features/alerts/alert-menu", () => ({
  AlertMenu: () => (
    <button type="button" data-testid="alert-menu-stub">
      menu
    </button>
  ),
}));

// jest.setup.ts replaces the alerts barrel with only the useAlerts mock.
// Provide the leaves the table and the cards need. Require the leaves
// directly instead of the whole barrel: a circular init between the barrel
// and useAlertTableTheme trips jsdom module loading (see the tab panel test).
jest.mock("@/entities/alerts/model", () => ({
  useAlerts: jest.fn(() => ({
    useErrorAlerts: jest.fn(() => ({ data: [] })),
  })),
  AlertKnownKeys: jest.requireActual("@/entities/alerts/model/types")
    .AlertKnownKeys,
  severityMapping: jest.requireActual("@/entities/alerts/model/types")
    .severityMapping,
  reverseSeverityMapping: jest.requireActual("@/entities/alerts/model/types")
    .reverseSeverityMapping,
  useAlertRowStyle: jest.requireActual(
    "@/entities/alerts/model/useAlertRowStyle"
  ).useAlertRowStyle,
  useAlertTableTheme: jest.fn(() => ({ theme: {}, setTheme: jest.fn() })),
  useSeverityMapping: jest.requireActual(
    "@/entities/alerts/model/useSeverityMapping"
  ).useSeverityMapping,
}));

// The toolbar is heavy; stub it and capture the props to assert the wiring.
let alertPresetManagerProps: Record<string, unknown> | null = null;
// AlertActions renders only while rows are selected; its props expose the
// table selection and the open flags of the incident modals.
let alertActionsProps: Record<string, unknown> | null = null;

jest.mock("@/features/presets/presets-manager", () => ({
  AlertPresetManager: (props: Record<string, unknown>) => {
    alertPresetManagerProps = props;
    return null;
  },
  evalWithContext: jest.requireActual(
    "@/features/presets/presets-manager/lib/eval-with-context"
  ).evalWithContext,
}));

jest.mock("@/widgets/alerts-table/ui/alert-actions", () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    alertActionsProps = props;
    return null;
  },
}));
jest.mock("@/features/filter/facet-panel-server-side", () => ({
  FacetsPanelServerSide: jest.fn(() => null),
}));
jest.mock("@/features/filter", () => ({
  Pagination: jest.fn(() => null),
}));
jest.mock("@/features/alerts/severity-mapping", () => ({
  SeverityMappingFacet: jest.fn(() => null),
}));
jest.mock("@/features/alerts/alert-detail-sidebar", () => ({
  AlertSidebar: jest.fn(() => null),
}));

// jest.setup.ts pins useSearchParams to an empty query string; the tests for
// ?createIncidentsFromLastAlerts need a controllable query string.
let mockSearchParams = new URLSearchParams();
const mockRouterReplace = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: mockRouterReplace,
    back: jest.fn(),
  }),
  usePathname: () => "/alerts/feed",
  useSearchParams: () => mockSearchParams,
}));
jest.mock("@/components/ui/DateRangePickerV2", () => ({
  __esModule: true,
  default: jest.fn(() => null),
}));
jest.mock("@/components/ui/useTimeframeState", () => ({
  useTimeframeState: jest.fn(() => [
    { type: "all-time", isPaused: false },
    jest.fn(),
  ]),
}));
jest.mock("@/widgets/alerts-table/ui/alert-table-headers", () => ({
  __esModule: true,
  default: jest.fn(() => null),
}));
jest.mock("@/widgets/alerts-table/ui/SettingsSelection", () => ({
  __esModule: true,
  default: jest.fn(() => (
    <button type="button" data-testid="settings-button">
      settings
    </button>
  )),
}));
jest.mock("@/entities/users/model/useUser", () => ({
  useUser: jest.fn(() => undefined),
}));
jest.mock("@/entities/users/ui", () => ({
  UserStatefulAvatar: jest.fn(() => null),
}));

// Column state: the component destructures every field, provide them all.
const columnStateValues = {
  columnVisibility: {},
  columnOrder: [],
  columnRenameMapping: {},
  columnTimeFormats: {},
  columnListFormats: {},
  setColumnTimeFormats: jest.fn(),
  setColumnListFormats: jest.fn(),
  setColumnOrder: jest.fn(),
  setColumnVisibility: jest.fn(),
  setColumnRenameMapping: jest.fn(),
  updateMultipleColumnConfigs: jest.fn(),
  useBackend: false,
  isLoading: false,
};

jest.mock("@/entities/presets/model", () => ({
  usePresetColumnState: jest.fn(() => columnStateValues),
}));

// useAlertView, useLabelColors, useSeverityMapping and useGroupExpansion
// stay real: the view and the colors come from jsdom localStorage, and the
// tests seed the view through the same storage key.

const PRESET_NAME = "feed";
const VIEW_KEY = `keephq-alert-view-${PRESET_NAME}`;

const makeAlert = (overrides: Partial<AlertDto> = {}): AlertDto => ({
  id: "alert-1",
  event_id: "event-1",
  name: "Payment service down",
  status: Status.Firing,
  lastReceived: new Date("2026-01-01T10:00:00.000Z"),
  environment: "production",
  source: ["grafana"],
  pushed: true,
  fingerprint: "fp-1",
  deleted: false,
  dismissed: false,
  ticket_url: "",
  enriched_fields: [],
  ...overrides,
});

const alertWithSeverity = (
  fingerprint: string,
  name: string,
  severity: Severity
): AlertDto =>
  makeAlert({ fingerprint, name, severity, labels: { env: severity } });

interface HarnessProps {
  alerts: AlertDto[];
}

function Harness({ alerts }: HarnessProps) {
  const columns = useAlertTableCols({
    presetName: PRESET_NAME,
    isCheckboxDisplayed: true,
    isMenuDisplayed: true,
  });
  return (
    <AlertTableServerSide
      alerts={alerts}
      alertsTotalCount={alerts.length}
      columns={columns}
      initialFacets={[]}
      presetName={PRESET_NAME}
      facetsCel={null}
      facetsPanelRefreshToken={undefined}
      isAsyncLoading={false}
    />
  );
}

// jsdom has no IntersectionObserver for Tremor; not needed for the stubs.

const seedView = (view: "table" | "cards", sectionBy: string | null) => {
  window.localStorage.setItem(
    VIEW_KEY,
    JSON.stringify({ version: 1, view, sectionBy })
  );
};

// Tremor forwards data-testid="alerts-table" to the inner <table> as well;
// the list wrapper is the div among the matches.
const tableElement = () => document.querySelector("table");

const listWrapper = () =>
  Array.from(document.querySelectorAll('[data-testid="alerts-table"]')).find(
    (element) => element.tagName === "DIV"
  ) as HTMLElement;

const clickSwitch = (testId: string) =>
  act(async () => {
    fireEvent.click(screen.getByTestId(testId));
  });

const readStoredView = () =>
  JSON.parse(window.localStorage.getItem(VIEW_KEY) ?? "null");

beforeEach(() => {
  window.localStorage.clear();
  alertPresetManagerProps = null;
  alertActionsProps = null;
  mockSearchParams = new URLSearchParams();
  mockUseReactTableCalls.length = 0;
  jest.clearAllMocks();
});

describe("AlertTableServerSide view switch", () => {
  it("renders the table by default with the Card scrollable and Table pressed", () => {
    render(
      <Harness
        alerts={[
          alertWithSeverity("fp-c", "Charlie", Severity.Critical),
          alertWithSeverity("fp-l", "Lima", Severity.Low),
        ]}
      />
    );

    expect(tableElement()).not.toBeNull();
    expect(screen.queryByTestId("alerts-cards")).toBeNull();
    const card = screen.getByTestId("alerts-container");
    expect(card).toHaveClass("overflow-x-auto");
    expect(card).not.toHaveClass("overflow-x-clip");
    expect(screen.getByTestId("alert-view-table")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByTestId("alert-view-cards")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });

  it("renders cards instead of the table when the stored view is cards", () => {
    seedView("cards", null);
    render(
      <Harness
        alerts={[
          alertWithSeverity("fp-c", "Charlie", Severity.Critical),
          alertWithSeverity("fp-l", "Lima", Severity.Low),
        ]}
      />
    );

    expect(screen.getByTestId("alerts-cards")).toBeInTheDocument();
    expect(screen.getAllByTestId("alert-card")).toHaveLength(2);
    expect(document.querySelector("table")).toBeNull();
    const card = screen.getByTestId("alerts-container");
    expect(card).toHaveClass("overflow-x-clip");
    expect(card).not.toHaveClass("overflow-x-auto");
    expect(screen.getByTestId("alert-view-cards")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByTestId("alert-view-table")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });

  it("persists the view through the switch buttons", async () => {
    render(
      <Harness
        alerts={[alertWithSeverity("fp-c", "Charlie", Severity.Critical)]}
      />
    );
    expect(tableElement()).not.toBeNull();

    await clickSwitch("alert-view-cards");
    expect(readStoredView()).toMatchObject({ view: "cards", sectionBy: null });
    expect(screen.getByTestId("alerts-cards")).toBeInTheDocument();
    expect(document.querySelector("table")).toBeNull();

    await clickSwitch("alert-view-table");
    expect(readStoredView()).toMatchObject({ view: "table", sectionBy: null });
    expect(tableElement()).not.toBeNull();
    expect(screen.queryByTestId("alerts-cards")).toBeNull();
  });

  it("sections cards by the stored status column and activates grouping", () => {
    seedView("cards", "status");
    render(
      <Harness
        alerts={[
          makeAlert({ fingerprint: "fp-f", name: "Firing one" }),
          makeAlert({
            fingerprint: "fp-r",
            name: "Resolved one",
            status: Status.Resolved,
          }),
        ]}
      />
    );

    const sections = screen.getAllByTestId("alert-card-section");
    expect(sections).toHaveLength(2);
    expect(screen.getAllByTestId("alert-card")).toHaveLength(2);
    expect(alertPresetManagerProps).not.toBeNull();
    expect(alertPresetManagerProps!.isGroupingActive).toBe(true);
  });

  it("does not section when the stored column is absent from the table", () => {
    seedView("cards", "labels.nope");
    render(
      <Harness
        alerts={[
          alertWithSeverity("fp-c", "Charlie", Severity.Critical),
          alertWithSeverity("fp-l", "Lima", Severity.Low),
        ]}
      />
    );

    expect(screen.getByTestId("alerts-cards")).toBeInTheDocument();
    expect(screen.queryByTestId("alert-card-section")).toBeNull();
    expect(screen.getAllByTestId("alert-card")).toHaveLength(2);
    expect(alertPresetManagerProps!.isGroupingActive).toBe(false);
  });

  it("ignores sectionBy in the table view", () => {
    seedView("table", "status");
    render(
      <Harness
        alerts={[
          makeAlert({ fingerprint: "fp-f", name: "Firing one" }),
          makeAlert({
            fingerprint: "fp-r",
            name: "Resolved one",
            status: Status.Resolved,
          }),
        ]}
      />
    );

    expect(tableElement()).not.toBeNull();
    expect(screen.queryByTestId("alerts-cards")).toBeNull();
    expect(screen.queryByTestId("alert-card-section")).toBeNull();
    expect(screen.queryByTestId("alert-card")).toBeNull();
    expect(alertPresetManagerProps!.isGroupingActive).toBe(false);
  });

  it("keeps the grouping identity across a poll that replaces the alerts array", () => {
    seedView("cards", "status");
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const alerts = [
      makeAlert({ fingerprint: "fp-f", name: "Firing one" }),
      makeAlert({
        fingerprint: "fp-r",
        name: "Resolved one",
        status: Status.Resolved,
      }),
    ];
    const view = render(<Harness alerts={alerts} />);
    expect(screen.getAllByTestId("alert-card-section")).toHaveLength(2);

    // A poll returns the same alerts as fresh objects.
    view.rerender(
      <Harness
        alerts={[
          makeAlert({ fingerprint: "fp-f", name: "Firing one" }),
          makeAlert({
            fingerprint: "fp-r",
            name: "Resolved one",
            status: Status.Resolved,
          }),
        ]}
      />
    );

    expect(screen.getAllByTestId("alert-card-section")).toHaveLength(2);
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("keeps the shared empty state in the cards view", () => {
    seedView("cards", null);
    render(<Harness alerts={[]} />);

    expect(screen.getByText("No Alerts to Display")).toBeInTheDocument();
    expect(screen.queryByTestId("alerts-cards")).toBeNull();
    expect(screen.queryByTestId("alert-card")).toBeNull();
  });
});

describe("AlertTableServerSide grouping model wiring", () => {
  const firingAndResolved = () => [
    makeAlert({ fingerprint: "fp-f", name: "Firing one" }),
    makeAlert({
      fingerprint: "fp-r",
      name: "Resolved one",
      status: Status.Resolved,
    }),
  ];

  const latestOptions = () =>
    mockUseReactTableCalls[mockUseReactTableCalls.length - 1];

  it("passes one stable grouping reference across polls and section toggles", async () => {
    seedView("cards", "status");
    const view = render(<Harness alerts={firingAndResolved()} />);
    expect(screen.getAllByTestId("alert-card-section")).toHaveLength(2);

    // Toggling a section rerenders the whole component through the
    // expansion state it owns.
    fireEvent.click(screen.getAllByTestId("alert-card-section")[0]);
    // A poll returns the same alerts as fresh objects.
    view.rerender(<Harness alerts={firingAndResolved()} />);

    const groupingRefs = mockUseReactTableCalls.map(
      (options) => options.state.grouping
    );
    expect(groupingRefs.length).toBeGreaterThan(2);
    expect(new Set(groupingRefs).size).toBe(1);
    expect(groupingRefs[0]).toEqual(["status"]);
  });

  it("keeps one grouping reference in the table view across a poll", () => {
    const view = render(<Harness alerts={firingAndResolved()} />);
    view.rerender(<Harness alerts={firingAndResolved()} />);

    const groupingRefs = mockUseReactTableCalls.map(
      (options) => options.state.grouping
    );
    expect(groupingRefs.length).toBeGreaterThan(1);
    expect(new Set(groupingRefs).size).toBe(1);
    expect(groupingRefs[0]).toEqual([]);
  });

  it("feeds the table grouping through onGroupingChange and keeps it per view", async () => {
    render(<Harness alerts={firingAndResolved()} />);

    await act(async () => {
      latestOptions().onGroupingChange(["status"]);
    });
    expect(latestOptions().state.grouping).toEqual(["status"]);
    expect(alertPresetManagerProps!.isGroupingActive).toBe(true);

    await clickSwitch("alert-view-cards");
    expect(latestOptions().state.grouping).toEqual([]);
    expect(alertPresetManagerProps!.isGroupingActive).toBe(false);

    await clickSwitch("alert-view-table");
    expect(latestOptions().state.grouping).toEqual(["status"]);
    expect(alertPresetManagerProps!.isGroupingActive).toBe(true);
  });

  it("pads the list wrapper only in the cards view", async () => {
    render(<Harness alerts={firingAndResolved()} />);
    expect(listWrapper()).not.toHaveClass("p-3");

    await clickSwitch("alert-view-cards");
    expect(listWrapper()).toHaveClass("p-3");
    expect(screen.getByTestId("alerts-container")).toHaveClass("p-0");
  });
});

describe("AlertTableServerSide Section by wiring", () => {
  const twoAlertsWithLabels = [
    makeAlert({
      fingerprint: "fp-1",
      name: "Alpha",
      // The severity label key stays in the fixture: its option must read
      // "Label: severity" next to the field option "Alert severity (field)".
      labels: { env: "prod", team: "payments", severity: "critical" },
    }),
    makeAlert({ fingerprint: "fp-2", name: "Bravo", labels: { env: "dev" } }),
  ];

  beforeEach(() => {
    window.localStorage.clear();
    alertPresetManagerProps = null;
    jest.clearAllMocks();
  });

  it("passes no sectionBy in the table view", () => {
    render(<Harness alerts={twoAlertsWithLabels} />);
    expect(alertPresetManagerProps).not.toBeNull();
    expect(alertPresetManagerProps!.sectionBy).toBeUndefined();
  });

  it("offers built-in and label columns in the cards view", () => {
    seedView("cards", null);
    render(<Harness alerts={twoAlertsWithLabels} />);
    // Alpha carries a severity label: its option reads "Label: severity",
    // right after the field option "Alert severity (field)", so the two
    // severity axes stay distinguishable.
    expect(alertPresetManagerProps!.sectionBy).toMatchObject({
      value: null,
      options: [
        { value: "severity", label: "Alert severity (field)" },
        { value: "status", label: "Status" },
        { value: "source", label: "Source" },
        { value: "labels.env", label: "Label: env" },
        { value: "labels.severity", label: "Label: severity" },
        { value: "labels.team", label: "Label: team" },
      ],
    });
  });

  it("keeps a stored absent label at the end of the options", () => {
    seedView("cards", "labels.gone");
    render(<Harness alerts={twoAlertsWithLabels} />);
    const sectionBy = alertPresetManagerProps!.sectionBy as {
      value: string | null;
      options: { value: string; label: string }[];
    };
    expect(sectionBy.value).toBe("labels.gone");
    // Nothing is known about a column missing from the data, so it keeps
    // its raw id as the label.
    expect(sectionBy.options).toEqual([
      { value: "severity", label: "Alert severity (field)" },
      { value: "status", label: "Status" },
      { value: "source", label: "Source" },
      { value: "labels.env", label: "Label: env" },
      { value: "labels.severity", label: "Label: severity" },
      { value: "labels.team", label: "Label: team" },
      { value: "labels.gone", label: "labels.gone" },
    ]);
  });

  it("writes the chosen section column into the view config", async () => {
    seedView("cards", null);
    render(<Harness alerts={twoAlertsWithLabels} />);
    const sectionBy = alertPresetManagerProps!.sectionBy as {
      onChange: (value: string | null) => void;
    };
    await act(async () => {
      sectionBy.onChange("status");
    });
    expect(readStoredView()).toMatchObject({
      view: "cards",
      sectionBy: "status",
    });
    const updated = alertPresetManagerProps!.sectionBy as {
      value: string | null;
    };
    expect(updated.value).toBe("status");
  });

  it("sections by the real severity column with Critical first", () => {
    seedView("cards", "severity");
    render(
      <Harness
        alerts={[
          alertWithSeverity("fp-c1", "Charlie", Severity.Critical),
          alertWithSeverity("fp-l", "Lima", Severity.Low),
          alertWithSeverity("fp-c2", "Delta", Severity.Critical),
        ]}
      />
    );
    const sections = screen.getAllByTestId("alert-card-section");
    expect(sections).toHaveLength(2);
    expect(sections[0].textContent).toContain("Critical");
    expect(screen.getAllByTestId("alert-card")).toHaveLength(3);
  });

  it("sorts label options alphabetically regardless of alert key order", () => {
    seedView("cards", null);
    render(
      <Harness
        alerts={[
          makeAlert({
            fingerprint: "fp-1",
            name: "Alpha",
            labels: { staging: "s" },
          }),
          makeAlert({
            fingerprint: "fp-2",
            name: "Bravo",
            labels: { dev: "d" },
          }),
        ]}
      />
    );
    const sectionBy = alertPresetManagerProps!.sectionBy as {
      options: { value: string; label: string }[];
    };
    const labelOptions = sectionBy.options.filter((option) =>
      option.value.startsWith("labels.")
    );
    expect(labelOptions).toEqual([
      { value: "labels.dev", label: "Label: dev" },
      { value: "labels.staging", label: "Label: staging" },
    ]);
  });

  it("offers label keys with a dot in the options", () => {
    seedView("cards", null);
    render(
      <Harness
        alerts={[
          makeAlert({
            fingerprint: "fp-1",
            name: "Alpha",
            labels: {
              "app.kubernetes.io/name": "keep",
              env: "prod",
            },
          }),
        ]}
      />
    );
    const sectionBy = alertPresetManagerProps!.sectionBy as {
      options: { value: string; label: string }[];
    };
    expect(sectionBy.options).toEqual([
      { value: "severity", label: "Alert severity (field)" },
      { value: "status", label: "Status" },
      { value: "source", label: "Source" },
      {
        value: "labels.app.kubernetes.io/name",
        label: "Label: app.kubernetes.io/name",
      },
      { value: "labels.env", label: "Label: env" },
    ]);
  });

  it("keeps a stored built-in-looking column at the end of the options", () => {
    seedView("cards", "name");
    render(<Harness alerts={twoAlertsWithLabels} />);
    const sectionBy = alertPresetManagerProps!.sectionBy as {
      value: string | null;
      options: { value: string; label: string }[];
    };
    expect(sectionBy.value).toBe("name");
    expect(sectionBy.options).toEqual([
      { value: "severity", label: "Alert severity (field)" },
      { value: "status", label: "Status" },
      { value: "source", label: "Source" },
      { value: "labels.env", label: "Label: env" },
      { value: "labels.severity", label: "Label: severity" },
      { value: "labels.team", label: "Label: team" },
      { value: "name", label: "name" },
    ]);
  });
});

describe("AlertTableServerSide incident correlate from the sidebar", () => {
  beforeEach(() => {
    window.localStorage.clear();
    alertActionsProps = null;
    jest.clearAllMocks();
  });

  // Two alerts share the Critical section, so one card is the first and the
  // other is the second alert of its section.
  const criticalPairAndLow = [
    alertWithSeverity("fp-c1", "Charlie", Severity.Critical),
    alertWithSeverity("fp-l", "Lima", Severity.Low),
    alertWithSeverity("fp-c2", "Delta", Severity.Critical),
  ];

  // Opens the sidebar the way a card click does, then triggers the correlate
  // action the sidebar hands back to the table.
  const openSidebarAndCorrelate = async (name: string) => {
    const card = screen
      .getByText(name)
      .closest('[data-testid="alert-card"]') as HTMLElement;
    await act(async () => {
      fireEvent.click(card);
    });
    const sidebarProps = (AlertSidebar as jest.Mock).mock.calls.at(-1)![0] as {
      setIsIncidentSelectorOpen: () => void;
    };
    await act(async () => {
      sidebarProps.setIsIncidentSelectorOpen();
    });
  };

  it("selects only the opened alert when it is not the first of its section", async () => {
    seedView("cards", "severity");
    render(<Harness alerts={criticalPairAndLow} />);
    expect(screen.getAllByTestId("alert-card-section")).toHaveLength(2);

    await openSidebarAndCorrelate("Delta");

    expect(alertActionsProps!.selectedAlertsFingerprints).toEqual(["fp-c2"]);
    expect(alertActionsProps!.isIncidentSelectorOpen).toBe(true);
  });

  it("selects only the opened alert when it is the first of its section", async () => {
    seedView("cards", "severity");
    render(<Harness alerts={criticalPairAndLow} />);

    await openSidebarAndCorrelate("Charlie");

    expect(alertActionsProps!.selectedAlertsFingerprints).toEqual(["fp-c1"]);
    expect(alertActionsProps!.isIncidentSelectorOpen).toBe(true);
  });

  it("selects only the opened alert without grouping", async () => {
    seedView("cards", null);
    render(<Harness alerts={criticalPairAndLow} />);
    expect(screen.queryByTestId("alert-card-section")).toBeNull();

    await openSidebarAndCorrelate("Lima");

    expect(alertActionsProps!.selectedAlertsFingerprints).toEqual(["fp-l"]);
    expect(alertActionsProps!.isIncidentSelectorOpen).toBe(true);
  });

  it("replaces a pre-existing selection with only the opened alert", async () => {
    seedView("cards", "severity");
    render(<Harness alerts={criticalPairAndLow} />);
    expect(screen.getAllByTestId("alert-card-section")).toHaveLength(2);

    // The user had selected another alert through its card checkbox before
    // opening the sidebar.
    const otherCard = screen
      .getByText("Lima")
      .closest('[data-testid="alert-card"]') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(otherCard).getByRole("checkbox"));
    });
    expect(alertActionsProps!.selectedAlertsFingerprints).toEqual(["fp-l"]);

    await openSidebarAndCorrelate("Delta");

    // The correlate must not keep the old selection and must not toggle a
    // group row: exactly the opened alert is selected.
    expect(alertActionsProps!.selectedAlertsFingerprints).toEqual(["fp-c2"]);
    expect(alertActionsProps!.isIncidentSelectorOpen).toBe(true);
  });
});

describe("AlertTableServerSide create incidents from the last alerts", () => {
  const firingFiringResolved = [
    makeAlert({ fingerprint: "fp-1", name: "Alpha" }),
    makeAlert({ fingerprint: "fp-2", name: "Bravo" }),
    makeAlert({
      fingerprint: "fp-3",
      name: "Charlie",
      status: Status.Resolved,
    }),
  ];

  beforeEach(() => {
    window.localStorage.clear();
    alertActionsProps = null;
    mockSearchParams = new URLSearchParams({
      createIncidentsFromLastAlerts: "2",
    });
    jest.clearAllMocks();
  });

  it("selects the last N alerts of the page in server order with sections active", () => {
    seedView("cards", "status");
    render(<Harness alerts={firingFiringResolved} />);
    expect(screen.getAllByTestId("alert-card-section")).toHaveLength(2);

    expect(alertActionsProps!.selectedAlertsFingerprints).toEqual([
      "fp-2",
      "fp-3",
    ]);
    expect(alertActionsProps!.isCreateIncidentWithAIOpen).toBe(true);
  });

  it("selects the last N alerts of the page in server order without grouping", () => {
    seedView("cards", null);
    render(<Harness alerts={firingFiringResolved} />);
    expect(screen.queryByTestId("alert-card-section")).toBeNull();

    expect(alertActionsProps!.selectedAlertsFingerprints).toEqual([
      "fp-2",
      "fp-3",
    ]);
    expect(alertActionsProps!.isCreateIncidentWithAIOpen).toBe(true);
  });

  it("selects the same last N alerts in the Table view", () => {
    seedView("table", null);
    render(<Harness alerts={firingFiringResolved} />);

    expect(alertActionsProps!.selectedAlertsFingerprints).toEqual([
      "fp-2",
      "fp-3",
    ]);
    expect(alertActionsProps!.isCreateIncidentWithAIOpen).toBe(true);
  });

  it("waits for the first page before selecting the last N alerts", () => {
    seedView("cards", "status");
    // Cold start: the page mounts the table before the client query
    // delivers the first page of alerts.
    const view = render(<Harness alerts={[]} />);

    // While the table is empty nothing happens: no selection, the modal
    // flag is untouched (AlertActions stays unmounted) and the parameter
    // is not removed from the URL.
    expect(mockRouterReplace).not.toHaveBeenCalled();
    expect(alertActionsProps).toBeNull();

    view.rerender(<Harness alerts={firingFiringResolved} />);
    expect(screen.getAllByTestId("alert-card-section")).toHaveLength(2);

    expect(alertActionsProps!.selectedAlertsFingerprints).toEqual([
      "fp-2",
      "fp-3",
    ]);
    expect(alertActionsProps!.isCreateIncidentWithAIOpen).toBe(true);
    expect(mockRouterReplace).toHaveBeenCalledTimes(1);
    const [replacedUrl] = mockRouterReplace.mock.calls[0] as [string];
    expect(replacedUrl).not.toContain("createIncidentsFromLastAlerts");
  });

  it("keeps the parameter and the modal closed on an empty feed", () => {
    seedView("cards", "status");
    render(<Harness alerts={[]} />);

    // An empty feed is not a first page in flight: the parameter stays in
    // the URL, the modal flag is not set (AlertActions stays unmounted).
    expect(mockRouterReplace).not.toHaveBeenCalled();
    expect(alertActionsProps).toBeNull();
  });

  it("selects the whole page when it is shorter than N", () => {
    seedView("cards", null);
    // The incidents pages navigate with ?createIncidentsFromLastAlerts=50,
    // larger than a short first page: the last 50 of 2 alerts is all of it.
    mockSearchParams = new URLSearchParams({
      createIncidentsFromLastAlerts: "50",
    });
    render(<Harness alerts={firingFiringResolved.slice(0, 2)} />);

    expect(alertActionsProps!.selectedAlertsFingerprints).toEqual([
      "fp-1",
      "fp-2",
    ]);
    expect(alertActionsProps!.isCreateIncidentWithAIOpen).toBe(true);
    expect(mockRouterReplace).toHaveBeenCalledTimes(1);
    const [replacedUrl] = mockRouterReplace.mock.calls[0] as [string];
    expect(replacedUrl).not.toContain("createIncidentsFromLastAlerts");
  });

  it("selects the one alert of a single-alert page when N is one", () => {
    seedView("cards", null);
    mockSearchParams = new URLSearchParams({
      createIncidentsFromLastAlerts: "1",
    });
    render(<Harness alerts={[firingFiringResolved[0]]} />);

    expect(alertActionsProps!.selectedAlertsFingerprints).toEqual(["fp-1"]);
    expect(alertActionsProps!.isCreateIncidentWithAIOpen).toBe(true);
    expect(mockRouterReplace).toHaveBeenCalledTimes(1);
    const [replacedUrl] = mockRouterReplace.mock.calls[0] as [string];
    expect(replacedUrl).not.toContain("createIncidentsFromLastAlerts");
  });
});

describe("AlertTableServerSide section expansion state", () => {
  beforeEach(() => {
    window.localStorage.clear();
    alertPresetManagerProps = null;
    jest.clearAllMocks();
  });

  // Two Critical alerts and one Resolved Low alert: two severity sections,
  // and two status sections after Section by changes.
  const twoSeveritySections = [
    alertWithSeverity("fp-c1", "Charlie", Severity.Critical),
    alertWithSeverity("fp-c2", "Delta", Severity.Critical),
    makeAlert({
      fingerprint: "fp-l",
      name: "Lima",
      severity: Severity.Low,
      status: Status.Resolved,
    }),
  ];

  const criticalHeader = () =>
    screen
      .getAllByTestId("alert-card-section")
      .find((header) => header.textContent?.includes("Critical"))!;

  it("reads all expanded and collapses visible sections on the first Collapse All after Section by changes", async () => {
    seedView("cards", "severity");
    render(<Harness alerts={twoSeveritySections} />);
    const header = criticalHeader();
    fireEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "false");

    // Section by switches to another axis: the new sections start expanded.
    // The toolbar renders "Collapse All" when areAllGroupsExpanded() is true
    // and "Expand All" otherwise, so the two assertions below pin the button.
    const sectionBy = alertPresetManagerProps!.sectionBy as {
      onChange: (value: string | null) => void;
    };
    await act(async () => {
      sectionBy.onChange("status");
    });

    const headers = screen.getAllByTestId("alert-card-section");
    expect(headers).toHaveLength(2);
    for (const section of headers) {
      expect(section).toHaveAttribute("aria-expanded", "true");
    }
    expect(
      (alertPresetManagerProps!.areAllGroupsExpanded as () => boolean)()
    ).toBe(true);

    // The first click collapses the visible sections.
    await act(async () => {
      (alertPresetManagerProps!.onToggleAllGroups as () => void)();
    });
    for (const section of screen.getAllByTestId("alert-card-section")) {
      expect(section).toHaveAttribute("aria-expanded", "false");
    }
    expect(screen.queryByTestId("alert-card")).toBeNull();
  });

  it("keeps a collapsed section collapsed when it unmounts and mounts again", async () => {
    seedView("cards", "severity");
    const alertsOnly = twoSeveritySections;
    const lowOnly = [twoSeveritySections[2]];
    const view = render(<Harness alerts={alertsOnly} />);
    fireEvent.click(criticalHeader());
    expect(criticalHeader()).toHaveAttribute("aria-expanded", "false");

    // A filter or page change removes the Critical section from the page:
    // the visible sections are all expanded again.
    view.rerender(<Harness alerts={lowOnly} />);
    expect(screen.getAllByTestId("alert-card-section")).toHaveLength(1);
    expect(
      (alertPresetManagerProps!.areAllGroupsExpanded as () => boolean)()
    ).toBe(true);

    // The section comes back and is still collapsed: its cards stay hidden
    // while the untouched section shows its card.
    view.rerender(<Harness alerts={alertsOnly} />);
    expect(criticalHeader()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Delta")).toBeNull();
    expect(screen.getByText("Lima")).toBeInTheDocument();
  });
});
