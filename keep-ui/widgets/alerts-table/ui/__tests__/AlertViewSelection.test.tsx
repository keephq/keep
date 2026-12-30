import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { AlertViewSelection } from "../AlertViewSelection";

const setup = (view: "table" | "cards") => {
  const onChange = jest.fn();
  render(<AlertViewSelection view={view} onChange={onChange} />);
  return onChange;
};

describe("AlertViewSelection", () => {
  it("renders both buttons by test id", () => {
    setup("table");
    expect(screen.getByTestId("alert-view-table")).toBeInTheDocument();
    expect(screen.getByTestId("alert-view-cards")).toBeInTheDocument();
  });

  it("marks only the Table button as pressed in the table view", () => {
    setup("table");
    expect(screen.getByTestId("alert-view-table")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByTestId("alert-view-cards")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });

  it("marks only the Cards button as pressed in the cards view", () => {
    setup("cards");
    expect(screen.getByTestId("alert-view-cards")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByTestId("alert-view-table")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });

  it("calls onChange with the picked view", () => {
    const onChange = setup("table");

    fireEvent.click(screen.getByTestId("alert-view-cards"));
    expect(onChange).toHaveBeenCalledWith("cards");

    fireEvent.click(screen.getByTestId("alert-view-table"));
    expect(onChange).toHaveBeenCalledWith("table");
  });

  it("exposes the buttons by role and accessible name", () => {
    setup("cards");
    expect(
      screen.getByRole("button", { name: "Table", pressed: false })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Cards", pressed: true })
    ).toBeInTheDocument();
  });

  it("renders both buttons as type button so they never submit a form", () => {
    setup("table");
    expect(screen.getByTestId("alert-view-table")).toHaveAttribute(
      "type",
      "button"
    );
    expect(screen.getByTestId("alert-view-cards")).toHaveAttribute(
      "type",
      "button"
    );
  });

  // Pins the visible difference between the active and the inactive view
  // button: the active one is orange, the inactive one gray.
  it("colors the active view button orange and the inactive one gray in the table view", () => {
    setup("table");
    expect(screen.getByTestId("alert-view-table")).toHaveClass(
      "text-orange-500"
    );
    expect(screen.getByTestId("alert-view-cards")).toHaveClass("text-gray-500");
  });

  it("colors the active view button orange and the inactive one gray in the cards view", () => {
    setup("cards");
    expect(screen.getByTestId("alert-view-cards")).toHaveClass(
      "text-orange-500"
    );
    expect(screen.getByTestId("alert-view-table")).toHaveClass("text-gray-500");
  });

  it("exposes the wrapper as a named group for screen readers", () => {
    setup("table");
    expect(
      screen.getByRole("group", { name: "Alert view" })
    ).toBeInTheDocument();
  });

  // The Tremor tooltip renders into a floating div only after a hover and a
  // 300 ms delay, which cannot be asserted in jsdom without act warnings
  // flooding the output, so the tooltip text is not asserted here.
});
