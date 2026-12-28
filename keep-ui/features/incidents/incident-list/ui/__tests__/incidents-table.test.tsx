import { fireEvent, render, screen } from "@testing-library/react";
import type { PaginatedIncidentsDto } from "@/entities/incidents/model";
import IncidentsTable from "../incidents-table";

const FIRST_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_ID = "22222222-2222-4222-8222-222222222222";
const TIME_RANGE_CEL =
  "is_candidate == false && creation_time >= '2026-12-22T10:00:00.000Z'";
const LATER_TIME_RANGE_CEL =
  "is_candidate == false && creation_time >= '2026-12-22T10:00:06.000Z'";

let mockSelectedRows: Record<string, unknown> = {};

jest.mock("@tanstack/react-table", () => ({
  createColumnHelper: () => ({ display: jest.fn(), accessor: jest.fn() }),
  getCoreRowModel: jest.fn(),
  getSortedRowModel: jest.fn(),
  useReactTable: () => ({
    getSelectedRowModel: () => ({ rowsById: mockSelectedRows }),
  }),
}));
jest.mock("@tremor/react", () => ({
  Badge: () => null,
  Card: ({ children }: any) => <div>{children}</div>,
  Subtitle: () => null,
  Title: () => null,
}));
jest.mock("@heroicons/react/24/outline", () => ({
  DocumentChartBarIcon: () => null,
}));
jest.mock("@/components/ui", () => ({
  Button: ({ children, onClick, disabled, tooltip }: any) => (
    <button onClick={onClick} disabled={disabled} title={tooltip}>
      {children}
    </button>
  ),
  DynamicImageProviderIcon: () => null,
  Link: () => null,
}));
jest.mock("@/shared/ui", () => ({}));
jest.mock("@/shared/ui/FormattedContent/FormattedContent", () => ({}));
jest.mock("@/entities/users/ui", () => ({}));
jest.mock("@/entities/incidents/lib/utils", () => ({}));
jest.mock("@/entities/incidents/model", () => ({
  useIncidentActions: () => ({ bulkDeleteIncidents: jest.fn() }),
}));
jest.mock("@/features/workflows/manual-run-workflow", () => ({
  ManualRunWorkflowModal: () => null,
}));
jest.mock("@/features/incidents/merge-incidents", () => ({
  MergeIncidentsModal: () => null,
}));
jest.mock("@/features/incidents/change-incident-status", () => ({}));
jest.mock("@/features/filter/pagination", () => ({ Pagination: () => null }));
jest.mock("../incident-dropdown-menu", () => ({}));
jest.mock("../incident-table-component", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("../incidents-report", () => ({
  GenerateReportModal: ({ filterCel, onClose }: any) => (
    <div>
      <span data-testid="report-cel">{filterCel}</span>
      <button onClick={onClose}>Close report</button>
    </div>
  ),
}));

const renderTable = (filterCel: string) => (
  <IncidentsTable
    filterCel={filterCel}
    incidents={{ items: [], count: 0 } as unknown as PaginatedIncidentsDto}
    sorting={[]}
    setSorting={jest.fn()}
    pagination={{ limit: 20, offset: 0 }}
    setPagination={jest.fn()}
    editCallback={jest.fn()}
  />
);

const clickGenerateReport = () =>
  fireEvent.click(screen.getByRole("button", { name: "Generate report" }));

describe("IncidentsTable report", () => {
  beforeEach(() => {
    mockSelectedRows = {};
  });

  it("covers the time range when no incident is selected", () => {
    render(renderTable(TIME_RANGE_CEL));
    clickGenerateReport();

    expect(screen.getByTestId("report-cel").textContent).toBe(TIME_RANGE_CEL);
  });

  it("covers only the selected incidents", () => {
    mockSelectedRows = { [FIRST_ID]: {}, [SECOND_ID]: {} };
    render(renderTable(TIME_RANGE_CEL));
    clickGenerateReport();

    expect(screen.getByTestId("report-cel").textContent).toBe(
      "id in ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']"
    );
  });

  it("keeps the open report unchanged when the table refreshes", () => {
    const { rerender } = render(renderTable(TIME_RANGE_CEL));
    clickGenerateReport();
    rerender(renderTable(LATER_TIME_RANGE_CEL));

    expect(screen.getByTestId("report-cel").textContent).toBe(TIME_RANGE_CEL);
  });

  it("uses the current selection when the report is opened again", () => {
    const { rerender } = render(renderTable(TIME_RANGE_CEL));
    clickGenerateReport();
    fireEvent.click(screen.getByRole("button", { name: "Close report" }));
    expect(screen.queryByTestId("report-cel")).toBeNull();

    mockSelectedRows = { [FIRST_ID]: {} };
    rerender(renderTable(TIME_RANGE_CEL));
    clickGenerateReport();

    expect(screen.getByTestId("report-cel").textContent).toBe(
      "id in ['11111111-1111-4111-8111-111111111111']"
    );
  });
});
