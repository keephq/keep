import React, { useState } from "react";
import {
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  getCoreRowModel,
  getGroupedRowModel,
  Row,
  RowSelectionState,
  useReactTable,
} from "@tanstack/react-table";
import { AlertDto } from "@/entities/alerts/model";
import { Severity, Status } from "@/entities/alerts/model/types";
import { useSeverityMapping } from "@/entities/alerts/model/useSeverityMapping";
import { useLabelColors } from "@/entities/alerts/model/useLabelColors";
import { useAlertTableCols } from "@/widgets/alerts-table/lib/alert-table-utils";
import {
  getAlertCardSectionTitle,
  sortAlertCardSections,
  NO_SECTION_VALUE_TITLE,
  AlertCardSection,
} from "@/widgets/alerts-table/ui/alert-card-section";
import { useStickyCoverHeight } from "@/widgets/alerts-table/lib/use-sticky-cover-height";

// The sticky cover height comes from an IntersectionObserver, which jsdom
// does not have; tests drive the cover through the mocked hook instead.
jest.mock("@/widgets/alerts-table/lib/use-sticky-cover-height", () => ({
  useStickyCoverHeight: jest.fn(),
}));

const mockCoverHeight = useStickyCoverHeight as jest.Mock;

jest.mock("@/utils/hooks/useProviders", () => ({
  useProviders: jest.fn(() => ({ data: undefined })),
}));
jest.mock("@/utils/hooks/useExpandedRows", () => ({
  useExpandedRows: jest.fn(() => ({ isRowExpanded: () => false })),
}));
jest.mock("@/entities/alerts/model/useAlertRowStyle", () => ({
  useAlertRowStyle: jest.fn(() => ["default"]),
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

// useLocalStorage, useSeverityMapping and useLabelColors stay real: the
// harness reads the mapping from browser localStorage like AlertsCardsBody
// does and passes it down, and the tests set rules through jsdom
// localStorage.

const makeAlert = (overrides: Partial<AlertDto> = {}): AlertDto => ({
  id: "alert-1",
  event_id: "event-1",
  name: "Payment service down",
  status: Status.Firing,
  lastReceived: new Date("2026-01-01T10:00:00.000Z"),
  environment: "production",
  source: ["grafana", "prometheus"],
  pushed: true,
  fingerprint: "fp-1",
  deleted: false,
  dismissed: false,
  ticket_url: "",
  enriched_fields: [],
  ...overrides,
});

interface SectionHarnessProps {
  alerts: AlertDto[];
  grouping: string[];
  sectionIndex?: number;
  allSections?: boolean;
  isExpanded?: boolean;
  additionalCols?: string[];
  onToggle?: () => void;
  onInitialized?: (sectionKey: string) => void;
  onRowClick?: (alert: AlertDto) => void;
}

function SectionHarness({
  alerts,
  grouping,
  sectionIndex = 0,
  allSections = false,
  isExpanded = true,
  additionalCols = ["labels.env"],
  onToggle = () => {},
  onInitialized = () => {},
  onRowClick = () => {},
}: SectionHarnessProps) {
  const baseColumns = useAlertTableCols({
    presetName: "feed",
    isCheckboxDisplayed: true,
    isMenuDisplayed: true,
    additionalColsToGenerate: additionalCols,
  });
  const columns = baseColumns;
  const [rowSelection] = useState<RowSelectionState>({});
  const table = useReactTable({
    data: alerts,
    columns,
    getRowId: (row) => row.fingerprint,
    state: { rowSelection, grouping },
    getCoreRowModel: getCoreRowModel(),
    getGroupedRowModel: getGroupedRowModel(),
    autoResetPageIndex: false,
    autoResetExpanded: false,
  });
  const rows = table.getRowModel().rows;
  const { severityMapping } = useSeverityMapping();
  const [labelColorConfig] = useLabelColors();
  const commonProps = {
    severityMapping,
    labelColorConfig,
    isExpanded,
    lastViewedAlert: null,
    onToggle,
    onInitialized,
    onRowClick,
  };
  if (allSections) {
    return (
      <>
        {rows.map((row) => (
          <AlertCardSection key={row.id} row={row} {...commonProps} />
        ))}
      </>
    );
  }
  return <AlertCardSection row={rows[sectionIndex]} {...commonProps} />;
}

const setupHarness = (props: SectionHarnessProps) => {
  const utils = render(<SectionHarness {...props} />);
  const header = screen.getByTestId("alert-card-section");
  return { ...utils, header };
};

const sectionHeaders = () => screen.getAllByTestId("alert-card-section");

// jsdom normalizes hex colors to rgb(); accept either form.
const colorMatches = (styleValue: string, hex: string) => {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (
    styleValue.toLowerCase() === hex.toLowerCase() ||
    styleValue === `rgb(${r}, ${g}, ${b})`
  );
};

beforeEach(() => {
  window.localStorage.clear();
  mockCoverHeight.mockReturnValue(0);
});

describe("AlertCardSection", () => {
  it("shows the section title and the alert count for two alerts", () => {
    setupHarness({
      alerts: [
        makeAlert({ fingerprint: "fp-1", severity: Severity.Critical }),
        makeAlert({ fingerprint: "fp-2", severity: Severity.Critical }),
      ],
      grouping: ["severity"],
    });
    expect(screen.getByText("Critical")).toBeInTheDocument();
    expect(screen.getByTestId("alert-card-section-count")).toHaveTextContent(
      "2 alerts"
    );
  });

  it("shows '1 alert' for a single-alert section", () => {
    setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
    });
    expect(screen.getByTestId("alert-card-section-count")).toHaveTextContent(
      "1 alert"
    );
  });

  it("reflects isExpanded in aria-expanded", () => {
    const { rerender } = setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
      isExpanded: true,
    });
    expect(screen.getByTestId("alert-card-section")).toHaveAttribute(
      "aria-expanded",
      "true"
    );
    rerender(
      <SectionHarness
        alerts={[
          makeAlert({ fingerprint: "fp-1", severity: Severity.Critical }),
        ]}
        grouping={["severity"]}
        isExpanded={false}
      />
    );
    expect(screen.getByTestId("alert-card-section")).toHaveAttribute(
      "aria-expanded",
      "false"
    );
  });

  // Pins the contract the tester relied on: the header is a button-like
  // focusable element and aria-expanded is the exact string in both states.
  it("pins the header accessibility contract", () => {
    const { rerender } = setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
      isExpanded: true,
    });
    const header = screen.getByTestId("alert-card-section");
    expect(header).toHaveAttribute("role", "button");
    expect(header).toHaveAttribute("tabindex", "0");
    expect(header).toHaveAttribute("aria-expanded", "true");
    rerender(
      <SectionHarness
        alerts={[
          makeAlert({ fingerprint: "fp-1", severity: Severity.Critical }),
        ]}
        grouping={["severity"]}
        isExpanded={false}
      />
    );
    expect(screen.getByTestId("alert-card-section")).toHaveAttribute(
      "aria-expanded",
      "false"
    );
  });

  // The header sticks over the list inside the Card padded with p-3: the
  // negative margin must span the full inner width or cards peek through
  // the uncovered strips while scrolling.
  it("spans the full inner width of the p-3 wrapper with -mx-3", () => {
    setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
    });
    const header = screen.getByTestId("alert-card-section");
    expect(header).toHaveClass("-mx-3");
    expect(header).not.toHaveClass("-mx-2");
  });

  it("calls onToggle when the header is clicked", () => {
    const onToggle = jest.fn();
    const { header } = setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
      onToggle,
    });
    fireEvent.click(header);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("does not call onToggle when an interactive element inside the header is clicked", () => {
    const onToggle = jest.fn();
    const { header } = setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
      onToggle,
    });
    const button = document.createElement("button");
    header.appendChild(button);
    fireEvent.click(button);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("does not toggle when a menu-open element inside the header is clicked", () => {
    const onToggle = jest.fn();
    const { header } = setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
      onToggle,
    });
    const menu = document.createElement("div");
    menu.className = "menu-open";
    header.appendChild(menu);
    fireEvent.click(menu);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("toggles on Enter and Space keydown and prevents default for them", () => {
    const onToggle = jest.fn();
    const { header } = setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
      onToggle,
    });

    const enterEvent = createEvent.keyDown(header, { key: "Enter" });
    const preventEnter = jest.spyOn(enterEvent, "preventDefault");
    fireEvent(header, enterEvent);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(preventEnter).toHaveBeenCalledTimes(1);

    const spaceEvent = createEvent.keyDown(header, { key: " " });
    const preventSpace = jest.spyOn(spaceEvent, "preventDefault");
    fireEvent(header, spaceEvent);
    expect(onToggle).toHaveBeenCalledTimes(2);
    expect(preventSpace).toHaveBeenCalledTimes(1);
  });

  it("ignores keydown of other keys", () => {
    const onToggle = jest.fn();
    const { header } = setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
      onToggle,
    });
    fireEvent.keyDown(header, { key: "a" });
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("renders one card per sub-row when expanded", () => {
    setupHarness({
      alerts: [
        makeAlert({
          fingerprint: "fp-1",
          name: "Alpha",
          severity: Severity.Critical,
        }),
        makeAlert({
          fingerprint: "fp-2",
          name: "Bravo",
          severity: Severity.Critical,
        }),
      ],
      grouping: ["severity"],
    });
    const cards = screen.getAllByTestId("alert-card");
    expect(cards).toHaveLength(2);
    // The grid minimum collapses below 320px, so a narrow viewport clips
    // nothing.
    expect(cards[0].parentElement).toHaveClass(
      "grid-cols-[repeat(auto-fill,minmax(min(320px,100%),1fr))]"
    );
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.getByText("Bravo")).toBeInTheDocument();
  });

  it("renders no cards and a rotated chevron when collapsed", () => {
    setupHarness({
      alerts: [
        makeAlert({
          fingerprint: "fp-1",
          name: "Alpha",
          severity: Severity.Critical,
        }),
        makeAlert({
          fingerprint: "fp-2",
          name: "Bravo",
          severity: Severity.Critical,
        }),
      ],
      grouping: ["severity"],
      isExpanded: false,
    });
    expect(screen.queryByTestId("alert-card")).toBeNull();
    const header = screen.getByTestId("alert-card-section");
    const chevron = header.querySelector("svg");
    expect(chevron).not.toBeNull();
    expect(chevron).toHaveClass("-rotate-90");
  });

  it("keeps the chevron unrotated when expanded", () => {
    setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
      isExpanded: true,
    });
    const header = screen.getByTestId("alert-card-section");
    expect(header.querySelector("svg")).not.toHaveClass("-rotate-90");
  });

  it("registers itself with the grouped row id on mount", () => {
    const onInitialized = jest.fn();
    setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
      onInitialized,
    });
    expect(onInitialized).toHaveBeenCalledWith("severity:critical");
  });

  it("renders the severity dot with the palette class for critical", () => {
    setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
    });
    const dot = screen.getByTestId("alert-card-section-dot");
    expect(dot).toHaveClass("bg-red-500");
    expect(dot.style.backgroundColor).toBe("");
  });

  it("renders the default dot class for an unknown severity", () => {
    setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Low })],
      grouping: ["severity"],
    });
    const dot = screen.getByTestId("alert-card-section-dot");
    expect(dot).toHaveClass("bg-emerald-500");
  });

  it("colors the dot inline when the severity mapping applies", () => {
    window.localStorage.setItem(
      "keephq-severity-mapping",
      JSON.stringify({
        enabled: true,
        sourceField: "labels.priority",
        mappings: { p1: "#123456" },
      })
    );
    setupHarness({
      alerts: [
        makeAlert({
          fingerprint: "fp-1",
          severity: Severity.Critical,
          labels: { priority: "p1" },
        }),
      ],
      grouping: ["severity"],
    });
    const dot = screen.getByTestId("alert-card-section-dot");
    expect(colorMatches(dot.style.backgroundColor, "#123456")).toBe(true);
  });

  it("renders the severity dot for a labels.severity section", () => {
    setupHarness({
      alerts: [
        makeAlert({ fingerprint: "fp-1", labels: { severity: "critical" } }),
      ],
      grouping: ["labels.severity"],
      additionalCols: ["labels.severity"],
    });
    const dot = screen.getByTestId("alert-card-section-dot");
    expect(dot).toHaveClass("bg-red-500");
  });

  it("colors the labels.severity dot by the label value, not the field", () => {
    window.localStorage.setItem(
      "keephq-severity-mapping",
      JSON.stringify({
        enabled: true,
        sourceField: "severity",
        mappings: { info: "#123456" },
      })
    );
    setupHarness({
      // The field says critical, the section groups by the label info: the
      // dot must follow the label value.
      alerts: [
        makeAlert({
          fingerprint: "fp-1",
          severity: Severity.Critical,
          labels: { severity: "info" },
        }),
      ],
      grouping: ["labels.severity"],
      additionalCols: ["labels.severity"],
    });
    const dot = screen.getByTestId("alert-card-section-dot");
    expect(colorMatches(dot.style.backgroundColor, "#123456")).toBe(true);
  });

  // Pins the three gates of the mapping helper through the dot of a
  // labels.severity section: off, non-hex, no value.
  it("keeps the labels.severity dot neutral when the mapping is disabled", () => {
    window.localStorage.setItem(
      "keephq-severity-mapping",
      JSON.stringify({
        enabled: false,
        sourceField: "severity",
        mappings: { info: "#123456" },
      })
    );
    setupHarness({
      alerts: [
        makeAlert({
          fingerprint: "fp-1",
          severity: Severity.Critical,
          labels: { severity: "info" },
        }),
      ],
      grouping: ["labels.severity"],
      additionalCols: ["labels.severity"],
    });
    const dot = screen.getByTestId("alert-card-section-dot");
    expect(dot.style.backgroundColor).toBe("");
  });

  it("keeps the labels.severity dot neutral for a mapping value that is not hex", () => {
    window.localStorage.setItem(
      "keephq-severity-mapping",
      JSON.stringify({
        enabled: true,
        sourceField: "severity",
        mappings: { info: "red" },
      })
    );
    setupHarness({
      alerts: [
        makeAlert({
          fingerprint: "fp-1",
          severity: Severity.Critical,
          labels: { severity: "info" },
        }),
      ],
      grouping: ["labels.severity"],
      additionalCols: ["labels.severity"],
    });
    const dot = screen.getByTestId("alert-card-section-dot");
    expect(dot.style.backgroundColor).toBe("");
  });

  it("keeps the labels.severity dot neutral when the section has no value", () => {
    // The grouped row hands the helper undefined for a missing label (a
    // null label stringifies to "undefined" too), so the mapping holds an
    // entry for every no-value key.
    window.localStorage.setItem(
      "keephq-severity-mapping",
      JSON.stringify({
        enabled: true,
        sourceField: "severity",
        mappings: { null: "#123456", undefined: "#123456" },
      })
    );
    setupHarness({
      alerts: [
        makeAlert({
          fingerprint: "fp-1",
          severity: Severity.Critical,
          labels: { severity: null },
        }),
      ],
      grouping: ["labels.severity"],
      additionalCols: ["labels.severity"],
    });
    const dot = screen.getByTestId("alert-card-section-dot");
    expect(dot.style.backgroundColor).toBe("");
  });

  it("renders no dot for a labels.env section", () => {
    setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", labels: { env: "prod" } })],
      grouping: ["labels.env"],
    });
    expect(screen.queryByTestId("alert-card-section-dot")).toBeNull();
    expect(screen.getByText("prod")).toBeInTheDocument();
    expect(screen.getByTestId("alert-card-section-count")).toBeInTheDocument();
  });

  it("titles every missing, null or empty label section None", () => {
    // Rendered directly: setupHarness expects exactly one section header.
    render(
      <SectionHarness
        grouping={["labels.env"]}
        allSections
        alerts={[
          makeAlert({ fingerprint: "fp-missing", name: "Missing", labels: {} }),
          makeAlert({
            fingerprint: "fp-null",
            name: "NullLabel",
            labels: { env: null },
          }),
          makeAlert({
            fingerprint: "fp-empty",
            name: "EmptyLabel",
            labels: { env: "" },
          }),
        ]}
      />
    );
    const headers = sectionHeaders();
    expect(headers).toHaveLength(3);
    for (const header of headers) {
      expect(within(header).getByText("None")).toBeInTheDocument();
    }
  });

  it("joins a source array with a comma and a space in the title", () => {
    setupHarness({
      grouping: ["source"],
      alerts: [
        makeAlert({ fingerprint: "fp-1", source: ["grafana", "prometheus"] }),
      ],
    });
    // The card body shows the lowercase join, the header capitalizes it.
    expect(
      within(screen.getByTestId("alert-card-section")).getByText(
        "Grafana, prometheus"
      )
    ).toBeInTheDocument();
  });

  it("titles severity sections through the grouping value of a display column", () => {
    // The severity column stays a display column; the real columns carry
    // only getGroupingValue, no accessor. Titles then fall back to the
    // model key, and alerts without a severity keep the None title.
    render(
      <SectionHarness
        grouping={["severity"]}
        allSections
        alerts={[
          makeAlert({
            fingerprint: "fp-1",
            name: "Alpha",
            severity: Severity.Critical,
          }),
          makeAlert({ fingerprint: "fp-2", name: "NoSeverity" }),
        ]}
      />
    );
    const headers = sectionHeaders();
    expect(headers).toHaveLength(2);
    expect(within(headers[0]).getByText("Critical")).toBeInTheDocument();
    expect(
      within(headers[0]).getByTestId("alert-card-section-dot")
    ).toHaveClass("bg-red-500");
    expect(within(headers[1]).getByText("None")).toBeInTheDocument();
  });
});

describe("getAlertCardSectionTitle", () => {
  // Fake rows mimic a real grouped row: the title reads the raw value of the
  // group's first alert through getValue, groupingValue is only a fallback.
  const makeRow = (
    groupingColumnId: string | null,
    groupingValue: unknown
  ): Row<AlertDto> =>
    ({
      groupingColumnId,
      groupingValue,
      getValue: () => groupingValue,
    }) as unknown as Row<AlertDto>;

  it.each([
    ["severity", "critical", "Critical"],
    ["status", "firing", "Firing"],
    ["labels.env", "prod", "prod"],
    // Array values join with a comma; on a non-capitalized column the
    // values keep their case (a source array would additionally capitalize).
    ["labels.env", ["grafana", "prometheus"], "grafana, prometheus"],
    ["source", ["grafana", "prometheus"], "Grafana, prometheus"],
    ["severity", null, NO_SECTION_VALUE_TITLE],
    ["severity", undefined, NO_SECTION_VALUE_TITLE],
    ["severity", "", NO_SECTION_VALUE_TITLE],
  ])(
    "maps %s grouping value %p to the title %p",
    (columnId, value, expected) => {
      expect(getAlertCardSectionTitle(makeRow(columnId, value))).toBe(expected);
    }
  );
});

describe("sortAlertCardSections", () => {
  const makeRow = (
    groupingColumnId: string,
    groupingValue: string
  ): Row<AlertDto> =>
    ({
      groupingColumnId,
      groupingValue,
      getValue: () => groupingValue,
    }) as unknown as Row<AlertDto>;

  it("orders severity sections by rank with unknown severities last", () => {
    const rows = [
      makeRow("severity", "info"),
      makeRow("severity", "low"),
      makeRow("severity", "warning"),
      makeRow("severity", "mysterious"),
      makeRow("severity", "high"),
      makeRow("severity", "critical"),
    ];
    const sorted = sortAlertCardSections(rows);
    expect(sorted.map((row) => row.groupingValue)).toEqual([
      "critical",
      "high",
      "warning",
      "info",
      "low",
      "mysterious",
    ]);
  });

  it("orders non-severity sections alphabetically case-insensitive", () => {
    const rows = [
      makeRow("status", "Resolved"),
      makeRow("status", "firing"),
      makeRow("status", "Acknowledged"),
    ];
    const sorted = sortAlertCardSections(rows);
    expect(sorted.map((row) => row.groupingValue)).toEqual([
      "Acknowledged",
      "firing",
      "Resolved",
    ]);
  });

  it("does not mutate the input array", () => {
    const rows = [makeRow("severity", "low"), makeRow("severity", "critical")];
    const snapshot = [...rows];
    sortAlertCardSections(rows);
    expect(rows).toEqual(snapshot);
  });

  it("returns an empty array for an empty input", () => {
    expect(sortAlertCardSections([])).toEqual([]);
  });
});

// The cover hides the cards that pass through the top padding of the scroll
// container above a stuck header; the sentinel marks the spot the observer
// watches. The height comes from the mocked hook.
describe("AlertCardSection sticky cover", () => {
  it("renders the sentinel before the header", () => {
    setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
    });
    const header = screen.getByTestId("alert-card-section");
    const sentinel = header.parentElement!.firstElementChild as HTMLElement;
    expect(sentinel).toHaveClass("h-0");
    expect(sentinel).toHaveAttribute("aria-hidden", "true");
    expect(sentinel.nextElementSibling).toBe(header);
    expect(screen.queryByTestId("alert-card-section-cover")).toBeNull();
  });

  it("paints the cover above the header while the hook height is positive", () => {
    mockCoverHeight.mockReturnValue(18);
    setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
    });
    const header = screen.getByTestId("alert-card-section");
    const cover = screen.getByTestId("alert-card-section-cover");
    expect(cover).toHaveClass(
      "absolute",
      "inset-x-0",
      "bottom-full",
      "bg-white"
    );
    expect(cover).toHaveAttribute("aria-hidden", "true");
    expect(cover).toHaveStyle({ height: "18px" });
    expect(cover.parentElement).toBe(header);
  });

  it("renders no cover at rest", () => {
    mockCoverHeight.mockReturnValue(0);
    setupHarness({
      alerts: [makeAlert({ fingerprint: "fp-1", severity: Severity.Critical })],
      grouping: ["severity"],
    });
    expect(screen.queryByTestId("alert-card-section-cover")).toBeNull();
  });
});

// The model bucket key stringifies object values, so the section title must
// not fall back to "[object Object]".
describe("getAlertCardSectionTitle object values", () => {
  const rowWithValue = (value: unknown) =>
    ({
      groupingColumnId: "labels.env",
      groupingValue: String(value),
      getValue: (columnId: string) =>
        columnId === "labels.env" ? value : undefined,
    }) as unknown as Row<AlertDto>;

  it("titles a section of object-valued labels Multiple Objects", () => {
    expect(getAlertCardSectionTitle(rowWithValue({ app: "a", db: "b" }))).toBe(
      "Multiple Objects"
    );
  });

  it("keeps the joined title for array values", () => {
    expect(getAlertCardSectionTitle(rowWithValue(["app", "db"]))).toBe(
      "app, db"
    );
  });

  it("keeps the plain title for primitive values", () => {
    expect(getAlertCardSectionTitle(rowWithValue("prod"))).toBe("prod");
  });
});
