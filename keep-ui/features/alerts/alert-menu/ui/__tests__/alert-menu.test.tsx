import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { AlertMenu } from "../alert-menu";
import { useAlertRowStyle, type AlertDto } from "@/entities/alerts/model";

// AlertMenu reads the row style for the tray buttons (the hook runs
// unconditionally even in sidebar mode).
jest.mock("@/entities/alerts/model", () => ({
  useAlertRowStyle: jest.fn(() => ["relaxed"]),
}));

jest.mock("@/entities/alerts/model/useAlerts", () => ({
  useAlerts: () => ({ alertsMutator: jest.fn() }),
}));

jest.mock("@/utils/hooks/useProviders", () => ({
  useProviders: () => ({ data: { installed_providers: [] } }),
}));

jest.mock("@/utils/hooks/useLocalStorage", () => ({
  useLocalStorage: jest.fn(() => [[], jest.fn()]),
}));

jest.mock("@/utils/hooks/useExpandedRows", () => ({
  useExpandedRows: () => ({
    isRowExpanded: () => false,
    toggleRowExpanded: jest.fn(),
  }),
}));

// Minimal alert fixture: the menu only reads name, fingerprint, source and
// comments_count.
const alertFixture = {
  id: "alert-1",
  fingerprint: "fp-1",
  name: "CPU alert",
  source: ["prometheus"],
} as AlertDto;

describe("AlertMenu sidebar Comments entry point", () => {
  const setCommentsModalAlert = jest.fn();
  const setRunWorkflowModalAlert = jest.fn();
  const toggleSidebar = jest.fn();

  const renderMenu = (alert: AlertDto = alertFixture) =>
    render(
      <AlertMenu
        alert={alert}
        presetName="feed"
        isInSidebar={true}
        setCommentsModalAlert={setCommentsModalAlert}
        setRunWorkflowModalAlert={setRunWorkflowModalAlert}
        toggleSidebar={toggleSidebar}
      />
    );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders the Comments action in the sidebar actions panel", () => {
    renderMenu();

    const button = screen.getByRole("button", {
      name: "Comments for CPU alert",
    });
    expect(button).toBeInTheDocument();
    expect(screen.getByText("Comments")).toBeInTheDocument();
  });

  it("opens the comments modal and keeps the sidebar open (SB-05)", () => {
    renderMenu();

    fireEvent.click(screen.getByRole("button", { name: "Comments for CPU alert" }));

    expect(setCommentsModalAlert).toHaveBeenCalledWith(alertFixture);
    expect(toggleSidebar).not.toHaveBeenCalled();
  });

  it("closes the sidebar for the other panel actions", () => {
    renderMenu();

    fireEvent.click(screen.getByRole("button", { name: "Run Workflow" }));

    expect(setRunWorkflowModalAlert).toHaveBeenCalledWith(alertFixture);
    expect(toggleSidebar).toHaveBeenCalled();
  });

  it("shows the green indication and count when comments exist (SB-03)", () => {
    const alert = { ...alertFixture, comments_count: 2 } as AlertDto;
    renderMenu(alert);

    const button = screen.getByRole("button", { name: "Comments for CPU alert" });
    expect(button).toHaveAttribute("title", "Comments (2)");

    const svg = button.querySelector("svg");
    expect(svg).toHaveClass("text-green-500");
    expect(svg).not.toHaveClass("text-gray-400");
  });

  it("shows the gray indication without count when there are no comments", () => {
    renderMenu();

    const button = screen.getByRole("button", { name: "Comments for CPU alert" });
    expect(button).toHaveAttribute("title", "Comments");

    const svg = button.querySelector("svg");
    expect(svg).toHaveClass("text-gray-400");
    expect(svg).not.toHaveClass("text-green-500");
  });

  it("hides the Comments action when the modal setter is not provided", () => {
    render(
      <AlertMenu
        alert={alertFixture}
        presetName="feed"
        isInSidebar={true}
        toggleSidebar={toggleSidebar}
      />
    );

    expect(screen.queryByText("Comments")).not.toBeInTheDocument();
  });
});
