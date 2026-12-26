import { useState } from "react";
import { render, renderHook, screen, fireEvent } from "@testing-library/react";
import {
  ColumnDef,
  createTable,
  flexRender,
  getCoreRowModel,
} from "@tanstack/react-table";
import { AlertDto } from "@/entities/alerts/model";
import { useAlertTableCols } from "../alert-table-utils";
import { useLocalStorage } from "@/utils/hooks/useLocalStorage";
import { TimeFormatOption } from "../alert-table-time-format";

// Per-key overrides for the mocked useLocalStorage hook; tests that need a
// specific stored value write here instead of relying on the hook default.
const mockStorageOverrides: Record<string, unknown> = {};

jest.mock("@/utils/hooks/useLocalStorage", () => ({
  useLocalStorage: jest.fn((_key: string, initial: unknown) => [
    initial,
    jest.fn(),
  ]),
}));

beforeEach(() => {
  Object.keys(mockStorageOverrides).forEach(
    (key) => delete mockStorageOverrides[key]
  );
  (useLocalStorage as unknown as jest.Mock).mockImplementation(
    (key: string, initial: unknown) => [
      key in mockStorageOverrides ? mockStorageOverrides[key] : initial,
      jest.fn(),
    ]
  );
});
jest.mock("@/utils/hooks/useProviders", () => ({
  useProviders: jest.fn(() => ({ data: undefined })),
}));
jest.mock("@/utils/hooks/useConfig", () => ({
  useConfig: jest.fn(() => ({ data: {} })),
}));
jest.mock("@/utils/hooks/useExpandedRows", () => ({
  useExpandedRows: jest.fn(() => ({ isRowExpanded: () => false })),
}));
jest.mock("@/entities/alerts/model/useAlertRowStyle", () => ({
  useAlertRowStyle: jest.fn(() => ["default"]),
}));
jest.mock("@/entities/alerts/model/useSeverityMapping", () => ({
  useSeverityMapping: jest.fn(() => ({ severityMapping: undefined })),
}));
jest.mock("@/features/alerts/alert-menu", () => ({
  AlertMenu: () => null,
}));

const getMenuColumn = (columns: ColumnDef<AlertDto>[]) =>
  columns.find((col) => col.id === "alertMenu")!;

describe("useAlertTableCols alertMenu column", () => {
  it("keeps the menu cell identity stable across re-renders", () => {
    const { result, rerender } = renderHook(() =>
      useAlertTableCols({
        presetName: "feed",
        isMenuDisplayed: true,
        // new function each render, like an inline arrow in a parent component
        setRunWorkflowModalAlert: () => {},
      })
    );

    const firstCell = getMenuColumn(result.current).cell;
    rerender();
    rerender();

    expect(getMenuColumn(result.current).cell).toBe(firstCell);
  });

  it("does not remount the menu (state survives) when columns are rebuilt", () => {
    const alert = { fingerprint: "fp-1" } as AlertDto;

    function StatefulMenu() {
      const [open, setOpen] = useState(false);
      return (
        <button onClick={() => setOpen(true)}>
          {open ? "open" : "closed"}
        </button>
      );
    }
    const MenuComponent = () => <StatefulMenu />;

    function Harness() {
      // forces the hook (and the columns array) to be rebuilt on every render
      const [, setTick] = useState(0);
      const columns = useAlertTableCols({
        presetName: "feed",
        isMenuDisplayed: true,
        MenuComponent,
      });
      const cell = getMenuColumn(columns).cell;
      return (
        <div>
          <button onClick={() => setTick((t) => t + 1)}>rerender</button>
          {flexRender(cell, { row: { original: alert } } as any)}
        </div>
      );
    }

    render(<Harness />);
    fireEvent.click(screen.getByText("closed"));
    expect(screen.getByText("open")).toBeTruthy();

    fireEvent.click(screen.getByText("rerender"));

    expect(screen.getByText("open")).toBeTruthy();
  });

  it("uses the latest props without changing the cell identity", () => {
    const first = jest.fn();
    const second = jest.fn();
    const { result, rerender } = renderHook(
      ({ cb }: { cb: () => void }) =>
        useAlertTableCols({
          presetName: "feed",
          isMenuDisplayed: true,
          MenuComponent: () => {
            cb();
            return null;
          },
        }),
      { initialProps: { cb: first } }
    );
    const cell = getMenuColumn(result.current).cell as (c: any) => unknown;

    rerender({ cb: second });
    cell({ row: { original: {} } });

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

const TEST_DATE = new Date("2024-01-15T10:30:00.000Z");
const ISO_STRING = "2024-01-15T10:30:00.000Z";

const findColumn = (columns: ColumnDef<AlertDto>[], id: string) =>
  columns.find((column) => column.id === id)!;

const renderDateCell = (id: string, cell: unknown) =>
  render(
    flexRender(
      cell as any,
      {
        getValue: () => TEST_DATE,
        column: { id },
        row: { original: {} as AlertDto },
      } as any
    )
  );

describe("useAlertTableCols column formats", () => {
  it("renders the feed time format from local storage when no arguments are passed", () => {
    mockStorageOverrides["column-time-formats-feed"] = { lastReceived: "iso" };

    const { result } = renderHook(() =>
      useAlertTableCols({ presetName: "feed" })
    );

    renderDateCell(
      "lastReceived",
      findColumn(result.current, "lastReceived").cell
    );

    expect(screen.getByText(ISO_STRING)).toBeTruthy();
  });

  it("renders the backend time format for groups and updates immediately on change", () => {
    // stale local storage value must not win over the server-side config
    mockStorageOverrides["column-time-formats-feed"] = {
      lastReceived: "timeago",
    };

    const { result, rerender } = renderHook(
      ({ formats }: { formats: Record<string, TimeFormatOption> }) =>
        useAlertTableCols({ presetName: "feed", columnTimeFormats: formats }),
      { initialProps: { formats: { lastReceived: "local" } } }
    );

    let view = renderDateCell(
      "lastReceived",
      findColumn(result.current, "lastReceived").cell
    );
    expect(screen.getByText(TEST_DATE.toLocaleString())).toBeTruthy();
    view.unmount();

    rerender({ formats: { lastReceived: "iso" } });

    view = renderDateCell(
      "lastReceived",
      findColumn(result.current, "lastReceived").cell
    );
    expect(screen.getByText(ISO_STRING)).toBeTruthy();
    view.unmount();
  });

  it("respects an explicitly empty format object over local storage", () => {
    mockStorageOverrides["column-time-formats-feed"] = { lastReceived: "iso" };

    const { result } = renderHook(() =>
      useAlertTableCols({ presetName: "feed", columnTimeFormats: {} })
    );

    renderDateCell(
      "lastReceived",
      findColumn(result.current, "lastReceived").cell
    );

    // empty object means the default timeago rendering, not the stored iso
    expect(screen.queryByText(ISO_STRING)).toBeNull();
    expect(screen.getByText(/ago/)).toBeTruthy();
  });

  it("uses the rename mapping argument for baked header names", () => {
    const { result } = renderHook(() =>
      useAlertTableCols({
        presetName: "feed",
        columnRenameMapping: { lastReceived: "Last seen" },
      })
    );

    expect(findColumn(result.current, "lastReceived").header).toBe("Last seen");
    // an id missing from the mapping keeps the default display name
    expect(findColumn(result.current, "description").header).toBe(
      "Description"
    );
  });

  it("applies the list format argument to a dynamic list column", () => {
    const { result } = renderHook(() =>
      useAlertTableCols({
        presetName: "feed",
        additionalColsToGenerate: ["tags"],
        columnListFormats: { tags: "comma" },
      })
    );

    const listValue = '["k8s-prod", "payments"]';
    render(
      flexRender(
        findColumn(result.current, "tags").cell as any,
        {
          getValue: () => listValue,
          column: {
            id: "tags",
            getFacetedRowModel: () => ({
              rows: [{ getValue: () => listValue }],
            }),
          },
          row: { original: {} as AlertDto },
        } as any
      )
    );

    expect(screen.getByText("k8s-prod, payments")).toBeTruthy();
  });

  it("falls back to local storage for presets that pass no format arguments", () => {
    mockStorageOverrides["column-time-formats-incident-history"] = {
      lastReceived: "iso",
    };

    const { result } = renderHook(() =>
      useAlertTableCols({ presetName: "incident-history" })
    );

    renderDateCell(
      "lastReceived",
      findColumn(result.current, "lastReceived").cell
    );

    expect(screen.getByText(ISO_STRING)).toBeTruthy();
  });
});

describe("useAlertTableCols generated columns with dotted label keys", () => {
  const alertWithDottedLabel = {
    id: "alert-1",
    fingerprint: "fp-1",
    labels: {
      "app.kubernetes.io/name": "cards-view",
      severity: "critical",
    },
  } as unknown as AlertDto;

  const alertWithoutDottedLabel = {
    id: "alert-2",
    fingerprint: "fp-2",
    labels: {
      severity: "warning",
    },
  } as unknown as AlertDto;

  const buildTable = (columns: ColumnDef<AlertDto>[]) =>
    createTable({
      data: [alertWithDottedLabel, alertWithoutDottedLabel],
      columns,
      getCoreRowModel: getCoreRowModel(),
      state: {},
      onStateChange: () => {},
      renderFallbackValue: null,
    });

  it("resolves values and grouping for a label key that contains dots", () => {
    const { result } = renderHook(() =>
      useAlertTableCols({
        presetName: "feed",
        additionalColsToGenerate: [
          "labels.app.kubernetes.io/name",
          "labels.severity",
        ],
      })
    );

    const table = buildTable(result.current);
    const [rowWithLabel, rowWithoutLabel] = table.getRowModel().rows;

    expect(rowWithLabel.getValue("labels.app.kubernetes.io/name")).toBe(
      "cards-view"
    );
    expect(rowWithoutLabel.getValue("labels.app.kubernetes.io/name")).toBe(
      undefined
    );

    // row.getGroupingValue delegates to the column's getGroupingValue option
    expect(rowWithLabel.getGroupingValue("labels.app.kubernetes.io/name")).toBe(
      "cards-view"
    );
    expect(
      rowWithoutLabel.getGroupingValue("labels.app.kubernetes.io/name")
    ).toBe(undefined);

    // A regular label key keeps resolving through the normal nested path
    expect(rowWithLabel.getValue("labels.severity")).toBe("critical");
    expect(rowWithoutLabel.getValue("labels.severity")).toBe("warning");
  });
});
