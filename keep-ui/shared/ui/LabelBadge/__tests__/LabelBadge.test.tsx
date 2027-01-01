import React from "react";
import { render, screen } from "@testing-library/react";
import { LabelBadge } from "@/shared/ui/LabelBadge/LabelBadge";
import { LabelColor } from "@/shared/lib/color-utils";

const solidColor: LabelColor = {
  background: "#ff0000",
  text: "#ffffff",
  border: null,
};

const softColor: LabelColor = {
  background: "hsl(0, 82%, 92%)",
  text: "hsl(0, 55%, 30%)",
  border: "hsl(0, 55%, 75%)",
};

// The same values as keep's .invert-dark-mode, but scoped to the dark theme.
const DARK_THEME_FILTER_CLASS =
  "[html.workaround-dark_&]:[filter:invert(100%)_hue-rotate(180deg)_contrast(100%)]";

describe("LabelBadge", () => {
  it("renders name=value", () => {
    render(
      <LabelBadge
        name="severity"
        value="critical"
        color={solidColor}
        style="solid"
      />
    );
    expect(screen.getByTestId("label-badge")).toHaveTextContent(
      "severity=critical"
    );
  });

  it("applies the color as inline background and text", () => {
    render(
      <LabelBadge
        name="severity"
        value="critical"
        color={solidColor}
        style="solid"
      />
    );
    expect(screen.getByTestId("label-badge")).toHaveStyle({
      backgroundColor: "#ff0000",
      color: "#ffffff",
    });
  });

  it("keeps the true color in dark mode via the dark-scoped filter class", () => {
    render(
      <LabelBadge
        name="severity"
        value="critical"
        color={solidColor}
        style="solid"
      />
    );
    const badge = screen.getByTestId("label-badge");
    expect(badge).toHaveClass(DARK_THEME_FILTER_CLASS);
    expect(badge).not.toHaveClass("invert-dark-mode");
  });

  it("renders the neutral palette without a color", () => {
    render(
      <LabelBadge name="severity" value="critical" color={null} style="solid" />
    );
    const badge = screen.getByTestId("label-badge");
    expect(badge).toHaveClass("bg-gray-100");
    expect(badge).toHaveClass("text-gray-600");
    expect(badge).not.toHaveClass("invert-dark-mode");
    expect(badge).not.toHaveClass(DARK_THEME_FILTER_CLASS);
  });

  it("renders only the value when showName is false", () => {
    render(
      <LabelBadge
        name="severity"
        value="critical"
        color={solidColor}
        style="solid"
        showName={false}
      />
    );
    const badge = screen.getByTestId("label-badge");
    expect(badge).toHaveTextContent("critical");
    expect(badge).not.toHaveTextContent("severity=");
  });

  it("adds a border color in soft style", () => {
    render(
      <LabelBadge
        name="severity"
        value="critical"
        color={softColor}
        style="soft"
      />
    );
    const badge = screen.getByTestId("label-badge");
    expect(badge).toHaveClass("border");
    expect(badge).toHaveStyle({ borderColor: "hsl(0, 55%, 75%)" });
  });

  it("does not add a border in solid style", () => {
    render(
      <LabelBadge
        name="severity"
        value="critical"
        color={solidColor}
        style="solid"
      />
    );
    expect(screen.getByTestId("label-badge")).not.toHaveClass("border");
  });

  it("sets the title attribute to the visible text", () => {
    render(
      <LabelBadge
        name="severity"
        value="critical"
        color={solidColor}
        style="solid"
      />
    );
    expect(screen.getByTestId("label-badge")).toHaveAttribute(
      "title",
      "severity=critical"
    );
  });
});
