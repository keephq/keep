import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Table } from "@tanstack/table-core";
import { AlertDto } from "@/entities/alerts/model";
import {
  DEFAULT_LABEL_COLOR_CONFIG,
  useLabelColors,
} from "@/entities/alerts/model/useLabelColors";
import SettingsSelection from "@/widgets/alerts-table/ui/SettingsSelection";

// The settings panel renders every tab, so the theme tab needs its hook;
// override the global barrel mock the same way the theme tab test does.
jest.mock("@/entities/alerts/model", () => ({
  useAlerts: jest.fn(),
  useAlertTableTheme: jest.fn(() => ({ theme: {}, setTheme: jest.fn() })),
}));

// Keep parseLabelColorConfig real, mock only the hook; use the exact path
// that matches the import in the component.
jest.mock("@/entities/alerts/model/useLabelColors", () => {
  const actual = jest.requireActual("@/entities/alerts/model/useLabelColors");
  return { ...actual, useLabelColors: jest.fn() };
});

describe("SettingsSelection label colors tab", () => {
  const mockSetConfig = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    (useLabelColors as jest.Mock).mockReturnValue([
      DEFAULT_LABEL_COLOR_CONFIG,
      mockSetConfig,
    ]);
  });

  it("opens the popover, shows the sixth tab and the wider panel", async () => {
    // ColumnSelection only reads getAllColumns when the popover opens.
    const table = {
      getAllColumns: () => [],
    } as unknown as Table<AlertDto>;
    render(<SettingsSelection table={table} presetName="test" />);

    expect(screen.queryByTestId("tab-label-colors")).not.toBeInTheDocument();
    // The popover open transition updates outside the event, so wrap
    // the clicks in act to flush Headless UI state updates.
    await act(async () => {
      fireEvent.click(screen.getByTestId("settings-button"));
    });

    expect(screen.getByTestId("tab-columns")).toBeInTheDocument();
    expect(screen.getByTestId("tab-theme")).toBeInTheDocument();
    expect(screen.getByTestId("tab-severity")).toBeInTheDocument();
    expect(screen.getByTestId("tab-row-style")).toBeInTheDocument();
    expect(screen.getByTestId("tab-action-tray")).toBeInTheDocument();
    expect(screen.getByTestId("tab-label-colors")).toBeInTheDocument();

    // Tremor TabPanel keeps all panels mounted and hides inactive ones,
    // so the tab switch is observable through the hidden class.
    expect(screen.getByTestId("panel-label-colors")).toHaveClass("hidden");
    await act(async () => {
      fireEvent.click(screen.getByTestId("tab-label-colors"));
    });
    expect(screen.getByTestId("panel-label-colors")).not.toHaveClass("hidden");
    expect(
      within(screen.getByTestId("panel-label-colors")).getByTestId(
        "label-colors-apply"
      )
    ).toBeInTheDocument();
    expect(screen.getByTestId("settings-panel")).toHaveClass("w-[600px]");
    // The fixed width is capped to the viewport so a narrow screen keeps a
    // 1rem margin on each side.
    expect(screen.getByTestId("settings-panel")).toHaveClass(
      "max-w-[calc(100vw-2rem)]"
    );
  });
});
