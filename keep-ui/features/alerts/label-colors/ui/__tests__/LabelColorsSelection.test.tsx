import React from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  DEFAULT_LABEL_COLOR_CONFIG,
  LabelColorConfig,
  LabelColorRule,
  useLabelColors,
} from "@/entities/alerts/model/useLabelColors";
import {
  buildLabelColorConfig,
  LabelColorsSelection,
} from "../LabelColorsSelection";

// Keep parseLabelColorConfig real, mock only the hook; use the exact path
// that matches the import in the component.
jest.mock("@/entities/alerts/model/useLabelColors", () => {
  const actual = jest.requireActual("@/entities/alerts/model/useLabelColors");
  return { ...actual, useLabelColors: jest.fn() };
});

const makeRule = (overrides: Partial<LabelColorRule> = {}): LabelColorRule => ({
  id: "rule-1",
  label: "severity",
  mode: "values",
  values: {},
  fallback: null,
  ...overrides,
});

const makeConfig = (
  overrides: Partial<LabelColorConfig> = {}
): LabelColorConfig => ({
  version: 1,
  style: "solid",
  rules: [],
  ...overrides,
});

const mockSetConfig = jest.fn();
const mockOnClose = jest.fn();

const setup = (config: LabelColorConfig) => {
  (useLabelColors as jest.Mock).mockReturnValue([config, mockSetConfig]);
  render(<LabelColorsSelection onClose={mockOnClose} />);
};

// Opens the mode listbox of one rule and picks an option by name.
const chooseMode = (ruleIndex: number, mode: string) => {
  const rule = screen.getByTestId(`label-colors-rule-${ruleIndex}`);
  const modeWrapper = within(rule).getByLabelText("Color mode");
  fireEvent.click(within(modeWrapper).getByRole("button"));
  fireEvent.click(screen.getByRole("option", { name: mode }));
};

const importFile = async (content: string) => {
  const file = new File([content], "colors.json", {
    type: "application/json",
  });
  fireEvent.change(screen.getByTestId("label-colors-import-input"), {
    target: { files: [file] },
  });
};

// jsdom has no Blob.text(), so blob contents are read through FileReader.
const readBlobText = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });

describe("buildLabelColorConfig", () => {
  it("normalizes label keys and values and drops empty entries", () => {
    const result = buildLabelColorConfig("soft", [
      {
        id: "rule-1",
        label: " severity ",
        mode: "values",
        rows: [
          { value: " critical ", color: "#ff0000" },
          { value: "", color: "#0000ff" },
        ],
        fallback: null,
      },
      {
        id: "rule-2",
        label: "   ",
        mode: "unique",
        rows: [],
        fallback: null,
      },
    ]);
    expect(result).toEqual({
      version: 1,
      style: "soft",
      rules: [
        {
          id: "rule-1",
          label: "severity",
          mode: "values",
          values: { critical: "#ff0000" },
          fallback: null,
        },
      ],
    });
  });
});

describe("LabelColorsSelection", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  it("shows the rules from the stored config in the form", () => {
    setup(
      makeConfig({
        rules: [
          makeRule({
            values: { critical: "#ff0000", high: "#0000ff" },
            fallback: "#00ff00",
          }),
        ],
      })
    );
    expect(screen.getByLabelText("Label key")).toHaveValue("severity");
    const valueInputs = screen.getAllByLabelText("Value");
    expect(valueInputs).toHaveLength(2);
    expect(valueInputs[0]).toHaveValue("critical");
    expect(valueInputs[1]).toHaveValue("high");
    const colorInputs = screen.getAllByLabelText("Color");
    expect(colorInputs[0]).toHaveValue("#ff0000");
    expect(colorInputs[1]).toHaveValue("#0000ff");
    expect(screen.getByLabelText("Default color")).toHaveValue("#00ff00");
  });

  it("wraps the Label + Mode row and the footer buttons for narrow panels", () => {
    setup(DEFAULT_LABEL_COLOR_CONFIG);
    // The settings panel is capped to the viewport; these rows hold several
    // controls each and must wrap instead of pushing them out of view.
    const rule = screen.getByTestId("label-colors-rule-0");
    expect(within(rule).getByText("Label").parentElement).toHaveClass(
      "flex-wrap"
    );
    expect(screen.getByTestId("label-colors-export").parentElement).toHaveClass(
      "flex-wrap"
    );
  });

  it("adds an empty rule block with Values mode on Add rule", () => {
    setup(DEFAULT_LABEL_COLOR_CONFIG);
    expect(screen.getByTestId("label-colors-rule-0")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("label-colors-add-rule"));
    expect(screen.getByTestId("label-colors-rule-1")).toBeInTheDocument();
    const rule = screen.getByTestId("label-colors-rule-1");
    expect(within(rule).getByLabelText("Label key")).toHaveValue("");
    expect(within(rule).getByLabelText("Color mode")).toHaveTextContent(
      "Values"
    );
  });

  it("apply writes the normalized config through the setter and closes", () => {
    setup(
      makeConfig({
        rules: [
          makeRule({
            id: "rule-1",
            label: " severity ",
            values: { " critical ": "#ff0000", "": "#00ff00" },
            fallback: "#010203",
          }),
          makeRule({
            id: "rule-2",
            label: "cluster",
            values: { prod: "#00ff00" },
            fallback: null,
          }),
        ],
      })
    );
    fireEvent.click(screen.getByTestId("label-colors-apply"));
    expect(mockSetConfig).toHaveBeenCalledWith({
      version: 1,
      style: "solid",
      rules: [
        {
          id: "rule-1",
          label: "severity",
          mode: "values",
          values: { critical: "#ff0000" },
          fallback: "#010203",
        },
        {
          id: "rule-2",
          label: "cluster",
          mode: "values",
          values: { prod: "#00ff00" },
          fallback: null,
        },
      ],
    });
    expect(mockOnClose).toHaveBeenCalled();
  });

  it("drops rules with an empty label key on apply", () => {
    setup(
      makeConfig({
        rules: [
          makeRule({ id: "rule-1", label: "  " }),
          makeRule({ id: "rule-2", label: "cluster" }),
        ],
      })
    );
    fireEvent.click(screen.getByTestId("label-colors-apply"));
    expect(mockSetConfig).toHaveBeenCalledWith({
      version: 1,
      style: "solid",
      rules: [
        {
          id: "rule-2",
          label: "cluster",
          mode: "values",
          values: {},
          fallback: null,
        },
      ],
    });
  });

  it("reset restores defaults without writing to storage", () => {
    setup(
      makeConfig({
        style: "soft",
        rules: [makeRule({ values: { critical: "#ff0000" } })],
      })
    );
    fireEvent.click(screen.getByTestId("label-colors-reset"));
    expect(mockSetConfig).not.toHaveBeenCalled();
    expect(screen.getByTestId("label-colors-style-solid")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByTestId("label-colors-style-soft")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    expect(screen.getByLabelText("Label key")).toHaveValue("");
    expect(screen.getByLabelText("Value")).toHaveValue("");
  });

  it("imports a valid file into the draft without writing to storage", async () => {
    setup(DEFAULT_LABEL_COLOR_CONFIG);
    const imported = makeConfig({
      style: "soft",
      rules: [
        makeRule({
          id: "rule-9",
          label: "env",
          values: { prod: "#ff0000" },
          fallback: "#00ff00",
        }),
      ],
    });
    await importFile(JSON.stringify(imported));
    await waitFor(() => {
      expect(screen.getByLabelText("Label key")).toHaveValue("env");
    });
    expect(screen.getByTestId("label-colors-style-soft")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByLabelText("Color")).toHaveValue("#ff0000");
    expect(screen.getByLabelText("Default color")).toHaveValue("#00ff00");
    expect(mockSetConfig).not.toHaveBeenCalled();
    expect(
      screen.queryByTestId("label-colors-import-error")
    ).not.toBeInTheDocument();
  });

  it("shows an error and changes nothing for a file that is not JSON", async () => {
    setup(makeConfig({ rules: [makeRule({ label: "cluster" })] }));
    await importFile("{ not json");
    const error = await screen.findByTestId("label-colors-import-error");
    expect(error).toHaveTextContent(
      "The file is not a valid label colors document."
    );
    expect(error).toHaveRole("alert");
    expect(screen.getByLabelText("Label key")).toHaveValue("cluster");
    expect(mockSetConfig).not.toHaveBeenCalled();
  });

  it("regenerates duplicate rule ids from an imported file on apply", async () => {
    setup(DEFAULT_LABEL_COLOR_CONFIG);
    const imported = makeConfig({
      rules: [
        makeRule({ id: "rule-1", label: "one" }),
        makeRule({ id: "rule-1", label: "two" }),
      ],
    });
    await importFile(JSON.stringify(imported));
    await waitFor(() => {
      const labelInputs = screen.getAllByLabelText("Label key");
      expect(labelInputs).toHaveLength(2);
      expect(labelInputs[0]).toHaveValue("one");
      expect(labelInputs[1]).toHaveValue("two");
    });
    fireEvent.click(screen.getByTestId("label-colors-apply"));
    const applied = mockSetConfig.mock.calls[0][0] as LabelColorConfig;
    expect(applied.rules).toHaveLength(2);
    expect(applied.rules[0].id).not.toBe(applied.rules[1].id);
    expect(applied.rules.map((rule) => rule.label)).toEqual(["one", "two"]);
  });

  it("regenerates duplicate rule ids from the stored config on apply", () => {
    setup(
      makeConfig({
        rules: [
          makeRule({ id: "rule-1", label: "one" }),
          makeRule({ id: "rule-1", label: "two" }),
        ],
      })
    );
    fireEvent.click(screen.getByTestId("label-colors-apply"));
    const applied = mockSetConfig.mock.calls[0][0] as LabelColorConfig;
    expect(applied.rules).toHaveLength(2);
    expect(applied.rules[0].id).not.toBe(applied.rules[1].id);
  });

  it("shows an error and changes nothing for a JSON with a wrong schema", async () => {
    setup(makeConfig({ rules: [makeRule({ label: "cluster" })] }));
    await importFile(JSON.stringify({ version: 2, style: "solid", rules: [] }));
    const error = await screen.findByTestId("label-colors-import-error");
    expect(error).toHaveTextContent(
      "The file is not a valid label colors document."
    );
    expect(screen.getByLabelText("Label key")).toHaveValue("cluster");
    expect(mockSetConfig).not.toHaveBeenCalled();
  });

  it("moves rules up and down and removes a rule", () => {
    setup(
      makeConfig({
        rules: [
          makeRule({ id: "rule-1", label: "one" }),
          makeRule({ id: "rule-2", label: "two" }),
          makeRule({ id: "rule-3", label: "three" }),
        ],
      })
    );
    expect(screen.getByTestId("label-colors-rule-up-0")).toBeDisabled();
    expect(screen.getByTestId("label-colors-rule-down-2")).toBeDisabled();

    fireEvent.click(screen.getByTestId("label-colors-rule-up-1"));
    expect(
      within(screen.getByTestId("label-colors-rule-0")).getByLabelText(
        "Label key"
      )
    ).toHaveValue("two");

    fireEvent.click(screen.getByTestId("label-colors-rule-down-0"));
    expect(
      within(screen.getByTestId("label-colors-rule-0")).getByLabelText(
        "Label key"
      )
    ).toHaveValue("one");

    fireEvent.click(screen.getByTestId("label-colors-rule-remove-0"));
    expect(
      within(screen.getByTestId("label-colors-rule-0")).getByLabelText(
        "Label key"
      )
    ).toHaveValue("two");
    expect(screen.queryByTestId("label-colors-rule-2")).not.toBeInTheDocument();
  });

  it("switching a rule to Generated hides its value rows and back shows them", () => {
    setup(
      makeConfig({ rules: [makeRule({ values: { critical: "#ff0000" } })] })
    );
    chooseMode(0, "Generated");
    const rule = screen.getByTestId("label-colors-rule-0");
    expect(within(rule).getByLabelText("Color mode")).toHaveTextContent(
      "Generated"
    );
    expect(screen.queryByLabelText("Value")).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "A color is generated from a hash of the value. Different values can get similar colors."
      )
    ).toBeInTheDocument();
    chooseMode(0, "Values");
    expect(screen.getByLabelText("Value")).toHaveValue("critical");
  });

  it("export downloads the normalized draft as JSON", async () => {
    const createObjectURLMock = jest.fn((_blob: Blob) => "blob:mock");
    const revokeObjectURLMock = jest.fn();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: createObjectURLMock,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: revokeObjectURLMock,
    });
    const clickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    const originalCreateElement = document.createElement.bind(document);
    const captured: { anchor: HTMLAnchorElement | null } = { anchor: null };
    jest.spyOn(document, "createElement").mockImplementation(((
      tagName: string,
      options?: ElementCreationOptions
    ) => {
      const element = originalCreateElement(tagName, options);
      if (tagName === "a") {
        captured.anchor = element as HTMLAnchorElement;
      }
      return element;
    }) as typeof document.createElement);

    setup(
      makeConfig({
        rules: [
          makeRule({
            label: " severity ",
            values: { " critical ": "#ff0000" },
            fallback: "#010203",
          }),
        ],
      })
    );
    fireEvent.click(screen.getByTestId("label-colors-export"));

    const expected = {
      version: 1,
      style: "solid",
      rules: [
        {
          id: "rule-1",
          label: "severity",
          mode: "values",
          values: { critical: "#ff0000" },
          fallback: "#010203",
        },
      ],
    };
    expect(createObjectURLMock).toHaveBeenCalledTimes(1);
    const blob = createObjectURLMock.mock.calls[0][0];
    await expect(readBlobText(blob)).resolves.toBe(
      JSON.stringify(expected, null, 2)
    );
    expect(captured.anchor?.download).toBe("keep-label-colors.json");
    expect(clickSpy).toHaveBeenCalled();
    expect(revokeObjectURLMock).toHaveBeenCalledWith("blob:mock");
  });

  it("clears and sets the default color of a rule", () => {
    setup(makeConfig({ rules: [makeRule({ fallback: "#010203" })] }));
    const fallbackInput = screen.getByLabelText("Default color");
    expect(fallbackInput).toHaveValue("#010203");
    expect(screen.getByLabelText("Clear default color")).not.toBeDisabled();

    fireEvent.change(fallbackInput, { target: { value: "#123456" } });
    expect(fallbackInput).toHaveValue("#123456");

    fireEvent.click(screen.getByLabelText("Clear default color"));
    expect(fallbackInput).toHaveValue("#8d8d99");
    expect(screen.getByLabelText("Clear default color")).toBeDisabled();

    fireEvent.click(screen.getByTestId("label-colors-apply"));
    expect(mockSetConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        rules: [expect.objectContaining({ fallback: null })],
      })
    );
  });

  it("shows Not set while the default color is unset", () => {
    setup(makeConfig({ rules: [makeRule({ fallback: null })] }));
    expect(screen.getByTestId("label-colors-fallback-0")).toHaveTextContent(
      "Not set"
    );
  });

  it("shows the stored hex next to the default color input", () => {
    setup(makeConfig({ rules: [makeRule({ fallback: "#00ff00" })] }));
    expect(screen.getByTestId("label-colors-fallback-0")).toHaveTextContent(
      "#00ff00"
    );
  });

  it("writes the chosen style on apply", () => {
    setup(DEFAULT_LABEL_COLOR_CONFIG);
    fireEvent.click(screen.getByTestId("label-colors-style-soft"));
    expect(screen.getByTestId("label-colors-style-soft")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    fireEvent.click(screen.getByTestId("label-colors-apply"));
    expect(mockSetConfig).toHaveBeenCalledWith(
      expect.objectContaining({ style: "soft" })
    );
    expect(mockOnClose).toHaveBeenCalled();
  });
});
