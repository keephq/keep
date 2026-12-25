import React, { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import {
  getCoreRowModel,
  getGroupedRowModel,
  RowSelectionState,
  useReactTable,
} from "@tanstack/react-table";
import { AlertDto } from "@/entities/alerts/model";
import { Severity, Status } from "@/entities/alerts/model/types";
import { useAlertTableCols } from "@/widgets/alerts-table/lib/alert-table-utils";
import { useGroupExpansion } from "@/utils/hooks/useGroupExpansion";
import { AlertsCardsBody } from "@/widgets/alerts-table/ui/alerts-cards-body";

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
// cards read their colors and mapping from browser localStorage.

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

const alertBySeverity = (
  fingerprint: string,
  name: string,
  severity: Severity
): AlertDto =>
  makeAlert({ fingerprint, name, severity, labels: { env: severity } });

interface BodyHarnessProps {
  alerts: AlertDto[];
  grouping?: string[];
  showSkeleton?: boolean;
  pageSize?: number;
  lastViewedAlert?: string | null;
  groupExpansionState?: ReturnType<typeof useGroupExpansion>;
  onRowClick?: (alert: AlertDto) => void;
  // Generated label columns of the table.
  additionalCols?: string[];
}

function BodyHarness({
  alerts,
  grouping = [],
  showSkeleton = false,
  pageSize,
  lastViewedAlert = null,
  groupExpansionState,
  onRowClick = () => {},
  additionalCols = ["labels.env"],
}: BodyHarnessProps) {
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
  // The body requires an expansion state: the harness passes its own
  // instance, so the harness buttons drive what the body reads.
  const localExpansion = useGroupExpansion(true);
  const expansion = groupExpansionState ?? localExpansion;
  return (
    <div>
      <button
        type="button"
        data-testid="toggle-all"
        onClick={() => expansion.toggleAll()}
      >
        toggle all
      </button>
      <button
        type="button"
        data-testid="collapse-all"
        onClick={() => expansion.collapseAll()}
      >
        collapse all
      </button>
      <button
        type="button"
        data-testid="expand-all"
        onClick={() => expansion.expandAll()}
      >
        expand all
      </button>
      <AlertsCardsBody
        table={table}
        showSkeleton={showSkeleton}
        pageSize={pageSize}
        lastViewedAlert={lastViewedAlert}
        onRowClick={onRowClick}
        groupExpansionState={expansion}
      />
    </div>
  );
}

const sectionHeaders = () => screen.getAllByTestId("alert-card-section");

const sectionOf = (header: HTMLElement) =>
  header.closest("section") as HTMLElement;

beforeEach(() => {
  window.localStorage.clear();
});

describe("AlertsCardsBody", () => {
  it("renders one card per row in a single grid container without sections when grouping is empty", () => {
    render(
      <BodyHarness
        alerts={[
          makeAlert({ fingerprint: "fp-1", name: "Alpha" }),
          makeAlert({ fingerprint: "fp-2", name: "Bravo" }),
        ]}
      />
    );
    const cards = screen.getAllByTestId("alert-card");
    expect(cards).toHaveLength(2);
    expect(cards[0].parentElement).toBe(cards[1].parentElement);
    expect(cards[0].parentElement).toHaveClass("grid");
    // The minimum collapses below 320px, so a narrow viewport clips nothing.
    expect(cards[0].parentElement).toHaveClass(
      "grid-cols-[repeat(auto-fill,minmax(min(320px,100%),1fr))]"
    );
    expect(screen.queryByTestId("alert-card-section")).toBeNull();
  });

  it("orders severity sections by rank and keeps each alert in its own section", () => {
    render(
      <BodyHarness
        grouping={["severity"]}
        alerts={[
          alertBySeverity("fp-w", "Whiskey", Severity.Warning),
          alertBySeverity("fp-c", "Charlie", Severity.Critical),
          alertBySeverity("fp-l", "Lima", Severity.Low),
          alertBySeverity("fp-h", "Hotel", Severity.High),
          alertBySeverity("fp-i", "India", Severity.Info),
        ]}
      />
    );
    const headers = sectionHeaders();
    expect(headers.map((header) => header.textContent)).toEqual([
      "Critical1 alert",
      "High1 alert",
      "Warning1 alert",
      "Info1 alert",
      "Low1 alert",
    ]);
    const expectedByName: Record<string, string> = {
      Charlie: "Critical",
      Hotel: "High",
      Whiskey: "Warning",
      India: "Info",
      Lima: "Low",
    };
    for (const [name, title] of Object.entries(expectedByName)) {
      const header = headers.find((candidate) =>
        candidate.textContent?.includes(title)
      )!;
      expect(within(sectionOf(header)).getByText(name)).toBeInTheDocument();
    }
    // No loose cards outside sections: every direct child of the body is a
    // section element and every card sits inside a section.
    const body = screen.getByTestId("alerts-cards");
    for (const child of Array.from(body.children)) {
      expect(child.tagName).toBe("SECTION");
    }
    for (const card of screen.getAllByTestId("alert-card")) {
      expect(card.closest("section")).not.toBeNull();
    }
  });

  it("orders labels.env sections alphabetically", () => {
    render(
      <BodyHarness
        grouping={["labels.env"]}
        alerts={[
          makeAlert({
            fingerprint: "fp-1",
            name: "Prod alert",
            labels: { env: "prod" },
          }),
          makeAlert({
            fingerprint: "fp-2",
            name: "Staging alert",
            labels: { env: "staging" },
          }),
          makeAlert({
            fingerprint: "fp-3",
            name: "Dev alert",
            labels: { env: "dev" },
          }),
        ]}
      />
    );
    expect(sectionHeaders().map((header) => header.textContent)).toEqual([
      "dev1 alert",
      "prod1 alert",
      "staging1 alert",
    ]);
  });

  it("collapses and expands a section by click without touching other sections", () => {
    render(
      <BodyHarness
        grouping={["severity"]}
        alerts={[
          alertBySeverity("fp-c", "Charlie", Severity.Critical),
          alertBySeverity("fp-w", "Whiskey", Severity.Warning),
        ]}
      />
    );
    const criticalHeader = sectionHeaders()[0];
    const warningHeader = sectionHeaders()[1];
    expect(
      within(sectionOf(criticalHeader)).getByText("Charlie")
    ).toBeInTheDocument();

    fireEvent.click(criticalHeader);
    expect(criticalHeader).toHaveAttribute("aria-expanded", "false");
    expect(within(sectionOf(criticalHeader)).queryByText("Charlie")).toBeNull();
    expect(warningHeader).toHaveAttribute("aria-expanded", "true");
    expect(
      within(sectionOf(warningHeader)).getByText("Whiskey")
    ).toBeInTheDocument();

    fireEvent.click(criticalHeader);
    expect(criticalHeader).toHaveAttribute("aria-expanded", "true");
    expect(
      within(sectionOf(criticalHeader)).getByText("Charlie")
    ).toBeInTheDocument();
    expect(warningHeader).toHaveAttribute("aria-expanded", "true");
  });

  it("collapses and expands every section through Collapse All and Expand All", () => {
    render(
      <BodyHarness
        grouping={["severity"]}
        alerts={[
          alertBySeverity("fp-c", "Charlie", Severity.Critical),
          alertBySeverity("fp-w", "Whiskey", Severity.Warning),
        ]}
      />
    );
    const [criticalHeader, warningHeader] = sectionHeaders();

    fireEvent.click(screen.getByTestId("collapse-all"));
    expect(criticalHeader).toHaveAttribute("aria-expanded", "false");
    expect(warningHeader).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("alert-card")).toBeNull();

    fireEvent.click(screen.getByTestId("expand-all"));
    expect(criticalHeader).toHaveAttribute("aria-expanded", "true");
    expect(warningHeader).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByTestId("alert-card")).toHaveLength(2);
  });

  it("keeps sections collapsed when the alerts array is replaced by a poll", () => {
    const alerts = [
      alertBySeverity("fp-c", "Charlie", Severity.Critical),
      alertBySeverity("fp-w", "Whiskey", Severity.Warning),
    ];
    const view = render(
      <BodyHarness grouping={["severity"]} alerts={alerts} />
    );
    const criticalHeader = sectionHeaders()[0];
    fireEvent.click(criticalHeader);
    expect(criticalHeader).toHaveAttribute("aria-expanded", "false");

    // A poll returns the same alerts as fresh objects.
    view.rerender(
      <BodyHarness
        grouping={["severity"]}
        alerts={[
          alertBySeverity("fp-c", "Charlie", Severity.Critical),
          alertBySeverity("fp-w", "Whiskey", Severity.Warning),
        ]}
      />
    );
    const rerenderedHeader = sectionHeaders()[0];
    expect(rerenderedHeader).toHaveAttribute("aria-expanded", "false");
    // The collapsed section stays collapsed; the untouched one stays expanded.
    expect(screen.queryByText("Charlie")).toBeNull();
    expect(screen.getByText("Whiskey")).toBeInTheDocument();
  });

  it("initializes every section id through the provided expansion state", () => {
    const groupExpansionState = {
      isGroupExpanded: jest.fn(() => true),
      toggleGroup: jest.fn(),
      initializeGroup: jest.fn(),
    } as unknown as ReturnType<typeof useGroupExpansion>;
    render(
      <BodyHarness
        grouping={["severity"]}
        groupExpansionState={groupExpansionState}
        alerts={[
          alertBySeverity("fp-c", "Charlie", Severity.Critical),
          alertBySeverity("fp-w", "Whiskey", Severity.Warning),
        ]}
      />
    );
    expect(groupExpansionState.initializeGroup).toHaveBeenCalledWith(
      "severity:critical"
    );
    expect(groupExpansionState.initializeGroup).toHaveBeenCalledWith(
      "severity:warning"
    );
  });

  it("works with the local expansion state when no prop is given", () => {
    render(
      <BodyHarness
        grouping={["severity"]}
        alerts={[alertBySeverity("fp-c", "Charlie", Severity.Critical)]}
      />
    );
    const header = sectionHeaders()[0];
    expect(header).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("alert-card")).toBeNull();
    fireEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("alert-card")).toBeInTheDocument();
  });

  it("renders pageSize skeleton placeholders and none without pageSize", () => {
    const view = render(
      <BodyHarness
        alerts={[makeAlert({ fingerprint: "fp-1" })]}
        showSkeleton
        pageSize={50}
      />
    );
    const skeleton = screen.getByTestId("alerts-cards-skeleton");
    expect(skeleton.children).toHaveLength(50);
    expect(skeleton).toHaveClass(
      "grid-cols-[repeat(auto-fill,minmax(min(320px,100%),1fr))]"
    );
    expect(screen.queryByTestId("alert-card")).toBeNull();

    view.rerender(
      <BodyHarness alerts={[makeAlert({ fingerprint: "fp-1" })]} showSkeleton />
    );
    expect(screen.getByTestId("alerts-cards-skeleton").children).toHaveLength(
      20
    );
  });

  it("renders both alerts with duplicated row ids without crashing", () => {
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    render(
      <BodyHarness
        grouping={["labels.env"]}
        alerts={[
          makeAlert({
            fingerprint: "fp-dup",
            name: "Alpha",
            labels: { env: "prod" },
          }),
          makeAlert({
            fingerprint: "fp-dup",
            name: "Bravo",
            labels: { env: "prod" },
          }),
        ]}
      />
    );
    expect(screen.getAllByTestId("alert-card")).toHaveLength(2);
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.getByText("Bravo")).toBeInTheDocument();
    const duplicateKeyErrors = consoleError.mock.calls.filter((args) =>
      args.some((arg) => String(arg).includes("same key"))
    );
    consoleError.mockRestore();
    expect(duplicateKeyErrors).toHaveLength(0);
  });

  // Pins the ungrouped path of the duplicated-ids trick: both loose cards
  // render and React logs no duplicate-key error.
  it("renders both loose cards for duplicated row ids without grouping", () => {
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    render(
      <BodyHarness
        alerts={[
          makeAlert({ fingerprint: "fp-dup", name: "Alpha" }),
          makeAlert({ fingerprint: "fp-dup", name: "Bravo" }),
        ]}
      />
    );
    const cards = screen.getAllByTestId("alert-card");
    expect(cards).toHaveLength(2);
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.getByText("Bravo")).toBeInTheDocument();
    expect(cards[0].parentElement).toBe(cards[1].parentElement);
    const duplicateKeyErrors = consoleError.mock.calls.filter((args) =>
      args.some((arg) => String(arg).includes("same key"))
    );
    consoleError.mockRestore();
    expect(duplicateKeyErrors).toHaveLength(0);
  });

  it("calls onRowClick with the alert when a card inside a section is clicked", () => {
    const onRowClick = jest.fn();
    const alert = alertBySeverity("fp-c", "Charlie", Severity.Critical);
    render(
      <BodyHarness
        grouping={["severity"]}
        alerts={[alert]}
        onRowClick={onRowClick}
      />
    );
    const card = screen.getByTestId("alert-card");
    fireEvent.click(card);
    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(onRowClick).toHaveBeenCalledWith(alert);
  });

  it("orders labels.severity sections by rank like severity sections", () => {
    render(
      <BodyHarness
        grouping={["labels.severity"]}
        additionalCols={["labels.severity"]}
        alerts={[
          makeAlert({
            fingerprint: "fp-w",
            name: "Whiskey",
            labels: { severity: "warning" },
          }),
          makeAlert({
            fingerprint: "fp-l",
            name: "Lima",
            labels: { severity: "low" },
          }),
        ]}
      />
    );
    const titles = sectionHeaders().map((header) =>
      header.textContent!.replace(/1 alert$/, "").toLowerCase()
    );
    expect(titles).toEqual(["warning", "low"]);
  });

  it("capitalizes labels.severity section titles", () => {
    render(
      <BodyHarness
        grouping={["labels.severity"]}
        additionalCols={["labels.severity"]}
        alerts={[
          makeAlert({
            fingerprint: "fp-l",
            name: "Lima",
            labels: { severity: "low" },
          }),
        ]}
      />
    );
    expect(within(sectionHeaders()[0]).getByText("Low")).toBeInTheDocument();
  });

  // A label that is not a severity column stays plain: alphabetical order,
  // lowercase titles, no rank. low/warning separates alphabetical from rank.
  it("keeps a labels.env section plain", () => {
    render(
      <BodyHarness
        grouping={["labels.env"]}
        alerts={[
          makeAlert({
            fingerprint: "fp-low",
            name: "Lima",
            labels: { env: "low" },
          }),
          makeAlert({
            fingerprint: "fp-warning",
            name: "Whiskey",
            labels: { env: "warning" },
          }),
        ]}
      />
    );
    const headers = sectionHeaders();
    expect(headers.map((header) => header.textContent)).toEqual([
      "low1 alert",
      "warning1 alert",
    ]);
    for (const header of headers) {
      expect(within(header).queryByTestId("alert-card-section-dot")).toBeNull();
    }
  });

  it("marks the card of the last viewed alert", () => {
    render(
      <BodyHarness
        grouping={["severity"]}
        lastViewedAlert="fp-w"
        alerts={[
          alertBySeverity("fp-c", "Charlie", Severity.Critical),
          alertBySeverity("fp-w", "Whiskey", Severity.Warning),
        ]}
      />
    );
    const cards = screen.getAllByTestId("alert-card");
    expect(cards).toHaveLength(2);
    const viewed = cards.find((card) => within(card).queryByText("Whiskey"));
    expect(viewed).toBeDefined();
    expect(viewed).toHaveClass("bg-orange-50");
    const other = cards.find((card) => card !== viewed);
    expect(other).not.toHaveClass("bg-orange-50");
  });
});
