import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Table } from "@tanstack/react-table";
import type { AlertDto } from "@/entities/alerts/model";
import { toast } from "react-toastify";
import AlertActions from "../alert-actions";
import { selfAssignAlerts } from "../../lib/self-assign-alerts";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock("@/shared/lib/hooks/useApi", () => ({
  useApi: () => ({}),
}));
jest.mock("@/utils/hooks/useConfig", () => ({
  useConfig: () => ({ data: {} }),
}));
jest.mock("@/shared/lib/state-utils", () => ({
  useRevalidateMultiple: () => jest.fn(),
}));
jest.mock("@/features/alerts/alert-associate-to-incident", () => ({
  AlertAssociateIncidentModal: () => null,
}));
jest.mock("@/features/alerts/alert-create-incident-ai", () => ({
  CreateIncidentWithAIModal: () => null,
}));
jest.mock(
  "@/features/alerts/alert-change-status/ui/alert-change-status-modal",
  () => ({ AlertChangeStatusModal: () => null })
);
jest.mock("react-toastify", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));
jest.mock("../../lib/self-assign-alerts");

const assign = jest.mocked(selfAssignAlerts);
const alerts = [
  { fingerprint: "first", lastReceived: new Date("2026-01-01") },
  { fingerprint: "second", lastReceived: new Date("2026-01-02") },
];

function renderActions(selected = ["first", "second"]) {
  const setRowSelection = jest.fn();
  const mutateAlerts = jest.fn();
  const table = {
    getSelectedRowModel: () => ({
      rows: alerts.map((original) => ({ original })),
    }),
    setRowSelection,
  } as unknown as Table<AlertDto>;

  render(
    <AlertActions
      selectedAlertsFingerprints={selected}
      table={table}
      clearRowSelection={jest.fn()}
      mutateAlerts={mutateAlerts}
      setIsIncidentSelectorOpen={jest.fn()}
      isIncidentSelectorOpen={false}
      setIsCreateIncidentWithAIOpen={jest.fn()}
      isCreateIncidentWithAIOpen={false}
    />
  );
  return { setRowSelection, mutateAlerts };
}

describe("bulk self-assignment", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it("does not assign when the confirmation is cancelled", () => {
    jest.spyOn(window, "confirm").mockReturnValue(false);
    renderActions();

    fireEvent.click(
      screen.getByRole("button", { name: "Self-assign 2 alert(s)" })
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it("retains failed alerts in the selection and refreshes successful updates", async () => {
    jest.spyOn(window, "confirm").mockReturnValue(true);
    assign.mockResolvedValue({ succeeded: ["first"], failed: ["second"] });
    const { setRowSelection, mutateAlerts } = renderActions();

    fireEvent.click(
      screen.getByRole("button", { name: "Self-assign 2 alert(s)" })
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Assigned 1 alert(s); failed to assign 1."
      )
    );
    expect(assign).toHaveBeenCalledWith(expect.anything(), alerts);
    expect(
      setRowSelection.mock.calls[0][0]({ first: true, second: true })
    ).toEqual({
      second: true,
    });
    expect(mutateAlerts).toHaveBeenCalledTimes(1);
  });

  it("does not enable bulk assignment for selected alerts missing from the current page", () => {
    renderActions(["first", "second", "missing"]);

    expect(
      screen.getByRole("button", { name: "Self-assign 3 alert(s)" })
    ).toBeDisabled();
  });
});
