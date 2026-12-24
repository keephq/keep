import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  getCoreRowModel,
  RowSelectionState,
  useReactTable,
} from "@tanstack/react-table";
import { AlertDto } from "@/entities/alerts/model";
import { Status } from "@/entities/alerts/model/types";
import { useAlertTableCols } from "@/widgets/alerts-table/lib/alert-table-utils";
import { AlertsTableBody } from "@/widgets/alerts-table/ui/alerts-table-body";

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
// jest.setup.ts mocks the alerts barrel down to useAlerts only, but full
// table rows render the extraPayload cell, which needs AlertKnownKeys from
// the same barrel. Re-register the mock with the constant added.
jest.mock("@/entities/alerts/model", () => ({
  useAlerts: jest.fn(() => ({
    useErrorAlerts: jest.fn(() => ({ data: [] })),
  })),
  AlertKnownKeys: jest.requireActual("@/entities/alerts/model/types")
    .AlertKnownKeys,
}));
jest.mock("@/features/alerts/alert-menu", () => ({
  AlertMenu: () => (
    <button type="button" data-testid="alert-menu-stub">
      menu
    </button>
  ),
}));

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

interface HarnessProps {
  alert: AlertDto;
  onRowClick: (alert: AlertDto) => void;
}

function Harness({ alert, onRowClick }: HarnessProps) {
  const columns = useAlertTableCols({
    presetName: "feed",
    isCheckboxDisplayed: true,
    isMenuDisplayed: true,
  });
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const table = useReactTable({
    data: [alert],
    columns,
    getRowId: (row) => row.fingerprint,
    state: { rowSelection },
    onRowSelectionChange: setRowSelection,
    getCoreRowModel: getCoreRowModel(),
  });
  return (
    <table>
      <AlertsTableBody
        table={table}
        showSkeleton={false}
        theme={{}}
        onRowClick={onRowClick}
        lastViewedAlert={null}
        presetName="feed"
      />
    </table>
  );
}

const setup = () => {
  const onRowClick = jest.fn();
  const alert = makeAlert();
  render(<Harness alert={alert} onRowClick={onRowClick} />);
  return { onRowClick, alert };
};

describe("AlertsTableBody row click", () => {
  it("calls onRowClick with the alert when a name cell is clicked", () => {
    const { onRowClick, alert } = setup();
    fireEvent.click(screen.getByTitle("Payment service down"));
    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(onRowClick).toHaveBeenCalledWith(alert);
  });

  it("does not call onRowClick when the menu stub inside the row is clicked", () => {
    const { onRowClick } = setup();
    fireEvent.click(screen.getByTestId("alert-menu-stub"));
    expect(onRowClick).not.toHaveBeenCalled();
  });
});
