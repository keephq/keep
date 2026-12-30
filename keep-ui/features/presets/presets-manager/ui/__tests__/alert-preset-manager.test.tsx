import { render, screen, fireEvent, within } from "@testing-library/react";
import { AlertPresetManager } from "../alert-preset-manager";
import { Table } from "@tanstack/react-table";
import { AlertDto } from "@/entities/alerts/model";

// Mock the dependencies
jest.mock("@/entities/presets/model/usePresets", () => ({
  usePresets: () => ({ dynamicPresets: [] }),
}));

jest.mock("@/entities/alerts/model", () => ({
  useAlerts: () => ({
    useErrorAlerts: () => ({ data: [] }),
  }),
}));

jest.mock("next/navigation", () => ({
  useRouter: () => ({
    push: jest.fn(),
  }),
}));

describe("AlertPresetManager", () => {
  const mockTable = {} as Table<AlertDto>;
  const mockToggleAll = jest.fn();
  const mockAreAllGroupsExpanded = jest.fn();
  
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should not show collapse/expand button when grouping is not active", () => {
    render(
      <AlertPresetManager
        presetName="test-preset"
        table={mockTable}
        isGroupingActive={false}
        onToggleAllGroups={mockToggleAll}
        areAllGroupsExpanded={mockAreAllGroupsExpanded}
      />
    );

    expect(screen.queryByText("Collapse All")).not.toBeInTheDocument();
    expect(screen.queryByText("Expand All")).not.toBeInTheDocument();
  });

  it("should show Collapse All button when grouping is active and all groups are expanded", () => {
    mockAreAllGroupsExpanded.mockReturnValue(true);

    render(
      <AlertPresetManager
        presetName="test-preset"
        table={mockTable}
        isGroupingActive={true}
        onToggleAllGroups={mockToggleAll}
        areAllGroupsExpanded={mockAreAllGroupsExpanded}
      />
    );

    const button = screen.getByText("Collapse All");
    expect(button).toBeInTheDocument();
  });

  it("should show Expand All button when grouping is active and not all groups are expanded", () => {
    mockAreAllGroupsExpanded.mockReturnValue(false);

    render(
      <AlertPresetManager
        presetName="test-preset"
        table={mockTable}
        isGroupingActive={true}
        onToggleAllGroups={mockToggleAll}
        areAllGroupsExpanded={mockAreAllGroupsExpanded}
      />
    );

    const button = screen.getByText("Expand All");
    expect(button).toBeInTheDocument();
  });

  it("should call onToggleAllGroups when button is clicked", () => {
    mockAreAllGroupsExpanded.mockReturnValue(true);

    render(
      <AlertPresetManager
        presetName="test-preset"
        table={mockTable}
        isGroupingActive={true}
        onToggleAllGroups={mockToggleAll}
        areAllGroupsExpanded={mockAreAllGroupsExpanded}
      />
    );

    const button = screen.getByText("Collapse All");
    fireEvent.click(button);

    expect(mockToggleAll).toHaveBeenCalledTimes(1);
  });

  it("should always show Test alerts button", () => {
    render(
      <AlertPresetManager
        presetName="test-preset"
        table={mockTable}
      />
    );

    const testButton = screen.getByRole("button", { name: "Test alerts" });
    fireEvent.click(testButton);
    expect(screen.getByTestId("push-alert-modal")).toBeInTheDocument();
  });

  it("should maintain button order and spacing", () => {
    mockAreAllGroupsExpanded.mockReturnValue(true);

    render(
      <AlertPresetManager
        presetName="test-preset"
        table={mockTable}
        isGroupingActive={true}
        onToggleAllGroups={mockToggleAll}
        areAllGroupsExpanded={mockAreAllGroupsExpanded}
      />
    );

    const buttons = screen.getAllByRole("button");
    
    // Should have at least the collapse button and test alerts button
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    
    // Check that buttons have consistent styling
    buttons.forEach(button => {
      expect(button.className).toContain("ml-2"); // margin-left spacing
    });
  });


});

describe("AlertPresetManager Section by selector", () => {
  const emptyTable = {} as Table<AlertDto>;
  const sectionOnChange = jest.fn();

  const sectionByProp = (value: string | null) => ({
    value,
    options: [
      { value: "severity", label: "Alert severity (field)" },
      { value: "labels.severity", label: "Label: severity" },
    ],
    onChange: sectionOnChange,
  });

  const openSectionBy = () => {
    fireEvent.click(
      within(screen.getByRole("group", { name: "Section by" })).getByRole(
        "button"
      )
    );
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders no Section by selector without the prop", () => {
    render(<AlertPresetManager presetName="test-preset" table={emptyTable} />);
    expect(screen.queryByTestId("section-by")).toBeNull();
  });

  it("shows the label of the current value in the trigger", () => {
    render(
      <AlertPresetManager
        presetName="test-preset"
        table={emptyTable}
        sectionBy={sectionByProp("severity")}
      />
    );
    const group = screen.getByRole("group", { name: "Section by" });
    const trigger = within(group).getByRole("button");
    expect(trigger).toBeInTheDocument();
    expect(trigger).toHaveTextContent("Alert severity (field)");
  });

  it("shows the label of a stored label value in the trigger", () => {
    render(
      <AlertPresetManager
        presetName="test-preset"
        table={emptyTable}
        sectionBy={sectionByProp("labels.severity")}
      />
    );
    expect(
      within(screen.getByRole("group", { name: "Section by" })).getByRole(
        "button"
      )
    ).toHaveTextContent("Label: severity");
  });

  it("shows None for a null value", () => {
    render(
      <AlertPresetManager
        presetName="test-preset"
        table={emptyTable}
        sectionBy={sectionByProp(null)}
      />
    );
    const trigger = within(
      screen.getByRole("group", { name: "Section by" })
    ).getByRole("button");
    expect(trigger).toHaveTextContent("None");
  });

  it("lists None and the option labels in order", () => {
    render(
      <AlertPresetManager
        presetName="test-preset"
        table={emptyTable}
        sectionBy={sectionByProp("severity")}
      />
    );
    openSectionBy();
    const optionNames = screen
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(optionNames).toEqual([
      "None",
      "Alert severity (field)",
      "Label: severity",
    ]);
  });

  it("titles the group with the stripe explanation", () => {
    render(
      <AlertPresetManager
        presetName="test-preset"
        table={emptyTable}
        sectionBy={sectionByProp("severity")}
      />
    );
    expect(screen.getByTestId("section-by")).toHaveAttribute(
      "title",
      "The colored stripe of a card always shows the alert severity field"
    );
  });

  it("calls onChange with the raw value of the chosen label", () => {
    render(
      <AlertPresetManager
        presetName="test-preset"
        table={emptyTable}
        sectionBy={sectionByProp("severity")}
      />
    );
    openSectionBy();
    fireEvent.click(screen.getByRole("option", { name: "Label: severity" }));
    expect(sectionOnChange).toHaveBeenCalledWith("labels.severity");
  });

  it("calls onChange with null when None is chosen", () => {
    render(
      <AlertPresetManager
        presetName="test-preset"
        table={emptyTable}
        sectionBy={sectionByProp("severity")}
      />
    );
    openSectionBy();
    fireEvent.click(screen.getByRole("option", { name: "None" }));
    expect(sectionOnChange).toHaveBeenCalledWith(null);
  });
});
