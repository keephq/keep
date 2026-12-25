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
  RowSelectionState,
  useReactTable,
  VisibilityState,
} from "@tanstack/react-table";
import { AlertDto } from "@/entities/alerts/model";
import { Severity, Status } from "@/entities/alerts/model/types";
import { useSeverityMapping } from "@/entities/alerts/model/useSeverityMapping";
import { useLabelColors } from "@/entities/alerts/model/useLabelColors";
import { useAlertTableCols } from "@/widgets/alerts-table/lib/alert-table-utils";
import { AlertCard } from "@/widgets/alerts-table/ui/alert-card";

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
    <>
      <button type="button" data-testid="alert-menu-stub">
        menu
      </button>
      <span role="button" data-testid="role-button-stub">
        role button
      </span>
    </>
  ),
}));

// useLocalStorage, useSeverityMapping and useLabelColors stay real: the
// harness reads the configs from browser localStorage like AlertsCardsBody
// does and passes them down, and the tests set rules through jsdom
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

interface HarnessProps {
  alert: AlertDto;
  onClick: (alert: AlertDto) => void;
  isCheckboxDisplayed?: boolean;
  isMenuDisplayed?: boolean;
  isLastViewed?: boolean;
  columnVisibility?: VisibilityState;
}

function Harness({
  alert,
  onClick,
  isCheckboxDisplayed = true,
  isMenuDisplayed = true,
  isLastViewed = false,
  columnVisibility,
}: HarnessProps) {
  const columns = useAlertTableCols({
    presetName: "feed",
    isCheckboxDisplayed,
    isMenuDisplayed,
  });
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const table = useReactTable({
    data: [alert],
    columns,
    getRowId: (row) => row.fingerprint,
    state: { rowSelection, columnVisibility },
    onRowSelectionChange: setRowSelection,
    getCoreRowModel: getCoreRowModel(),
  });
  const row = table.getRowModel().rows[0];
  const { severityMapping } = useSeverityMapping();
  const [labelColorConfig] = useLabelColors();
  return (
    <>
      <output data-testid="selected">{String(row.getIsSelected())}</output>
      <AlertCard
        row={row}
        severityMapping={severityMapping}
        labelColorConfig={labelColorConfig}
        isLastViewed={isLastViewed}
        onClick={onClick}
      />
    </>
  );
}

const setup = (
  overrides: Partial<AlertDto> = {},
  props: Partial<HarnessProps> = {}
) => {
  const onClick = jest.fn();
  const alert = makeAlert(overrides);
  render(<Harness alert={alert} onClick={onClick} {...props} />);
  const card = screen.getByTestId("alert-card");
  return { onClick, alert, card };
};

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
});

describe("AlertCard", () => {
  it("renders the name with title, the description, sources joined and one icon per source", () => {
    const { card } = setup({
      description: "Latency above 5 seconds for 10 minutes",
    });

    const name = within(card).getByTitle("Payment service down");
    expect(name).toHaveTextContent("Payment service down");
    expect(
      within(card).getByText("Latency above 5 seconds for 10 minutes")
    ).toBeInTheDocument();
    expect(within(card).getByText("grafana, prometheus")).toBeInTheDocument();
    expect(within(card).getByAltText("grafana")).toBeInTheDocument();
    expect(within(card).getByAltText("prometheus")).toBeInTheDocument();
    expect(within(card).getAllByRole("img")).toHaveLength(2);
  });

  it("carries the ISO timestamp of lastReceived in the age title", () => {
    const { card } = setup();
    expect(
      within(card).getByTitle("2026-01-01T10:00:00.000Z")
    ).toBeInTheDocument();
  });

  it.each([
    ["critical", Severity.Critical, "border-red-500"],
    ["high", Severity.High, "border-orange-500"],
    ["warning", Severity.Warning, "border-yellow-500"],
    ["info", Severity.Info, "border-blue-500"],
    ["low", Severity.Low, "border-emerald-500"],
  ])("uses the severity strip color for %s", (_name, severity, className) => {
    const { card } = setup({ severity });
    expect(card).toHaveClass(className);
  });

  it("falls back to the emerald strip when severity is missing", () => {
    const { card } = setup({ severity: undefined });
    expect(card).toHaveClass("border-emerald-500");
  });

  it("applies an inline border color from the severity mapping", () => {
    window.localStorage.setItem(
      "keephq-severity-mapping",
      JSON.stringify({
        enabled: true,
        sourceField: "labels.priority",
        mappings: { p1: "#123456" },
      })
    );
    const { card } = setup({ labels: { priority: "p1" } });
    expect(colorMatches(card.style.borderLeftColor, "#123456")).toBe(true);
  });

  it("shows at most six badges and folds the rest into +N with the full list in title", () => {
    const labels: Record<string, unknown> = {};
    for (let index = 1; index <= 9; index++) {
      labels[`key${index}`] = `value${index}`;
    }
    const { card } = setup({ labels });
    const badges = within(card).getAllByTestId("label-badge");
    expect(badges).toHaveLength(6);
    const more = within(card).getByTestId("alert-card-more-labels");
    expect(more).toHaveTextContent("+3");
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(more).toHaveAttribute(
      "title",
      "key7=value7, key8=value8, key9=value9"
    );
  });

  it("keeps the visible +N in the accessible name of the collapsed control", () => {
    const labels: Record<string, unknown> = {};
    for (let index = 1; index <= 9; index++) {
      labels[`key${index}`] = `value${index}`;
    }
    const { card } = setup({ labels });
    // Label in Name: the name starts with the visible "+3" and still says
    // how many labels pressing reveals.
    expect(
      within(card).getByRole("button", { name: "+3 show 3 more labels" })
    ).toBeInTheDocument();
  });

  it("renders no more-labels button with six or fewer labels", () => {
    const labels: Record<string, unknown> = {};
    for (let index = 1; index <= 6; index++) {
      labels[`key${index}`] = `value${index}`;
    }
    const { card } = setup({ labels });
    expect(within(card).queryByTestId("alert-card-more-labels")).toBeNull();
  });

  it("expands and collapses the hidden labels through the disclosure without opening the sidebar", () => {
    const labels: Record<string, unknown> = {};
    for (let index = 1; index <= 9; index++) {
      labels[`key${index}`] = `value${index}`;
    }
    const { onClick, card } = setup({ labels });

    fireEvent.click(
      within(card).getByRole("button", { name: "+3 show 3 more labels" })
    );
    expect(within(card).getAllByTestId("label-badge")).toHaveLength(9);
    const less = within(card).getByRole("button", { name: "Show less" });
    expect(less).toHaveAttribute("aria-expanded", "true");
    // Every label is visible when expanded, so the hidden list drops too.
    expect(less).not.toHaveAttribute("title");

    fireEvent.click(less);
    expect(within(card).getAllByTestId("label-badge")).toHaveLength(6);
    expect(
      within(card).getByRole("button", { name: "+3 show 3 more labels" })
    ).toHaveAttribute("aria-expanded", "false");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("does not render the alertname label as a badge", () => {
    const { card } = setup({
      labels: { alertname: "PaymentAlert", team: "payments" },
    });
    const badgeTexts = within(card)
      .getAllByTestId("label-badge")
      .map((badge) => badge.textContent);
    expect(badgeTexts).toHaveLength(1);
    expect(badgeTexts[0]).toBe("team=payments");
    expect(within(card).queryByText("alertname=PaymentAlert")).toBeNull();
  });

  it("skips null, undefined and object label values", () => {
    const { card } = setup({
      labels: {
        empty: null,
        missing: undefined,
        nested: { inner: "value" },
        team: "payments",
      },
    });
    const badges = within(card).getAllByTestId("label-badge");
    expect(badges).toHaveLength(1);
    expect(badges[0]).toHaveTextContent("team=payments");
  });

  it("colors a label with a Values rule inline and keeps a ruleless label neutral", () => {
    window.localStorage.setItem(
      "keephq-label-color-rules",
      JSON.stringify({
        version: 1,
        style: "solid",
        rules: [
          {
            id: "rule-1",
            label: "team",
            mode: "values",
            values: { payments: "#336699" },
            fallback: null,
          },
        ],
      })
    );
    const { card } = setup({
      labels: { team: "payments", env: "prod" },
    });
    const badges = within(card).getAllByTestId("label-badge");
    expect(badges).toHaveLength(2);
    const colored = badges.find((badge) =>
      badge.textContent?.includes("team=payments")
    )!;
    expect(colorMatches(colored.style.backgroundColor, "#336699")).toBe(true);
    const neutral = badges.find((badge) =>
      badge.textContent?.includes("env=prod")
    )!;
    expect(neutral).toHaveClass("bg-gray-100");
    expect(neutral.style.backgroundColor).toBe("");
  });

  it("renders no description paragraph when the alert has none", () => {
    const { card } = setup({ description: undefined });
    expect(card.querySelector("p")).toBeNull();
  });

  it("does not produce duplicate React keys for duplicated sources", () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const { card } = setup({ source: ["grafana", "grafana"] });
    expect(within(card).getAllByTestId("provider-icon")).toHaveLength(2);
    const sameKeyCalls = errorSpy.mock.calls.filter((args) =>
      args.some((arg) => String(arg).includes("same key"))
    );
    errorSpy.mockRestore();
    expect(sameKeyCalls).toHaveLength(0);
  });

  it("skips empty-string label values", () => {
    const { card } = setup({ labels: { empty: "", team: "payments" } });
    const badges = within(card).getAllByTestId("label-badge");
    expect(badges).toHaveLength(1);
    expect(badges[0]).toHaveTextContent("team=payments");
    expect(within(card).queryByText("empty=")).toBeNull();
  });

  it("renders the card for an invalid lastReceived without throwing", () => {
    // The string is intentional: the card guards against non-Date values.
    const lastReceived = "not a date" as unknown as Date;
    expect(() => setup({ lastReceived })).not.toThrow();
  });

  it("opens the alert when the card body is clicked", () => {
    const { onClick, alert, card } = setup();
    fireEvent.click(card);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith(alert);
  });

  it("opens the alert once when the name button is clicked", () => {
    const { onClick, alert, card } = setup();
    const name = within(card).getByRole("button", {
      name: "Payment service down",
    });
    fireEvent.click(name);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith(alert);
  });

  // The card itself stays pointer-only; the name button is its keyboard
  // access to the sidebar.
  it.each([["Enter"], [" "]])(
    "opens the alert from the keyboard with %s on the focused name button",
    (key) => {
      const { onClick, alert, card } = setup();
      const name = within(card).getByRole("button", {
        name: "Payment service down",
      });
      name.focus();
      const event = createEvent.keyDown(name, { key });
      const preventDefault = jest.spyOn(event, "preventDefault");
      fireEvent(name, event);
      expect(onClick).toHaveBeenCalledTimes(1);
      expect(onClick).toHaveBeenCalledWith(alert);
      expect(preventDefault).toHaveBeenCalledTimes(1);
    }
  );

  it("keeps the card a plain div without role or tab index", () => {
    const { card } = setup();
    expect(card).not.toHaveAttribute("role");
    expect(card).not.toHaveAttribute("tabindex");
  });

  it.each([
    ["checkbox input", "input"],
    ["menu stub", '[data-testid="alert-menu-stub"]'],
    ["role button element", '[data-testid="role-button-stub"]'],
  ])("does not open the alert when clicking the %s", (_name, selector) => {
    const { onClick, card } = setup();
    const target = card.querySelector(selector)!;
    fireEvent.click(target);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("toggles row selection through the checkbox cell", () => {
    const { onClick, card } = setup();
    const checkbox = card.querySelector('input[type="checkbox"]')!;
    fireEvent.click(checkbox);
    expect(screen.getByTestId("selected")).toHaveTextContent("true");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("marks the card as last viewed", () => {
    const { card } = setup({}, { isLastViewed: true });
    expect(card).toHaveClass("bg-orange-50");
  });

  it("renders without the checkbox column", () => {
    const { card, onClick } = setup(
      {},
      { isCheckboxDisplayed: false, isMenuDisplayed: false }
    );
    expect(card.querySelector('input[type="checkbox"]')).toBeNull();
    expect(screen.queryByTestId("alert-menu-stub")).toBeNull();
    expect(card).toBeInTheDocument();
    fireEvent.click(card);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("renders without the menu column", () => {
    const { card } = setup({}, { isMenuDisplayed: false });
    expect(screen.queryByTestId("alert-menu-stub")).toBeNull();
    expect(card).toBeInTheDocument();
  });

  // "group" makes the real menu action tray appear on hover through
  // group-hover:opacity-100; border-l-4 is the severity strip base.
  it("keeps the group wrapper and the severity strip base classes", () => {
    const { card } = setup();
    expect(card).toHaveClass("group");
    expect(card).toHaveClass("border-l-4");
  });

  it("still renders checkbox and menu cells when their columns are hidden", () => {
    setup(
      {},
      { columnVisibility: { checkbox: false, status: false, alertMenu: false } }
    );
    const card = screen.getByTestId("alert-card");
    expect(card.querySelector('input[type="checkbox"]')).not.toBeNull();
    expect(screen.getByTestId("alert-menu-stub")).toBeInTheDocument();
  });

  it("converts a string lastReceived and exposes its ISO title", () => {
    // The string is intentional: the card converts non-Date values.
    const lastReceived = "2026-02-03T04:05:06.000Z" as unknown as Date;
    const { card } = setup({ lastReceived });
    expect(
      within(card).getByTitle("2026-02-03T04:05:06.000Z")
    ).toBeInTheDocument();
  });
});
