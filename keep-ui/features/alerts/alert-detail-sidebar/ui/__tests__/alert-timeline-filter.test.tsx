import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { AlertTimelineFilter } from "../alert-timeline-filter";
import {
  DEFAULT_ENABLED_GROUPS,
  EnabledGroups,
  GROUPS,
} from "../../lib/timeline-groups";

// Give the icons stable test ids so the checked state of menu items can be
// asserted without depending on the actual SVG output.
jest.mock("@heroicons/react/24/outline", () => ({
  AdjustmentsHorizontalIcon: () => <span data-testid="icon-trigger" />,
  CheckIcon: () => <span data-testid="icon-check" />,
  ArrowUturnLeftIcon: () => <span data-testid="icon-reset" />,
}));

const openMenu = () => {
  // The Headless UI MenuButton toggle listens to click.
  fireEvent.click(screen.getByRole("button", { name: "Filter events" }));
};

const openMenuWithKeyboard = () => {
  // ArrowDown on the trigger opens the menu and activates the first item.
  // Headless UI keeps focus on the role="menu" container (tabIndex 0) and
  // tracks the active item through aria-activedescendant, so subsequent
  // keydown events are dispatched on the container, not on the item button.
  fireEvent.keyDown(screen.getByRole("button", { name: "Filter events" }), {
    key: "ArrowDown",
  });
};

type RenderProps = {
  groups: EnabledGroups;
  onChange: (groups: EnabledGroups) => void;
  onReset: () => void;
};

const renderFilter = (props: RenderProps) =>
  render(<AlertTimelineFilter {...props} />);

describe("AlertTimelineFilter", () => {
  it("exposes the trigger under the accessible name 'Filter events'", () => {
    renderFilter({
      groups: DEFAULT_ENABLED_GROUPS,
      onChange: jest.fn(),
      onReset: jest.fn(),
    });

    const trigger = screen.getByRole("button", { name: "Filter events" });
    expect(trigger).toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("renders six groups with the enabled ones checked", () => {
    renderFilter({
      groups: DEFAULT_ENABLED_GROUPS,
      onChange: jest.fn(),
      onReset: jest.fn(),
    });

    openMenu();

    for (const group of GROUPS) {
      expect(screen.getByText(group.label)).toBeInTheDocument();
    }

    expect(screen.getByText("Reset to default")).toBeInTheDocument();

    // Only the default group is enabled, so exactly one check icon.
    const checkIcons = screen.getAllByTestId("icon-check");
    expect(checkIcons).toHaveLength(1);
    expect(
      screen.getByText("Firing and resolved").closest("button")
    ).toContainElement(checkIcons[0]);
    expect(
      screen.getByText("Other status changes").closest("button")
    ).not.toContainElement(checkIcons[0]);
  });

  it("exposes the group items as menuitemcheckbox and the reset as menuitem", () => {
    renderFilter({
      groups: DEFAULT_ENABLED_GROUPS,
      onChange: jest.fn(),
      onReset: jest.fn(),
    });

    openMenu();

    const groupItems = screen.getAllByRole("menuitemcheckbox");
    expect(groupItems).toHaveLength(GROUPS.length);
    expect(groupItems.map((item) => item.textContent)).toEqual(
      GROUPS.map((group) => group.label)
    );

    // The reset action is a plain menu item, not a checkbox.
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
    expect(
      screen.getByRole("menuitem", { name: "Reset to default" })
    ).toBeInTheDocument();
  });

  it("keeps aria-checked in sync with the groups across re-renders", () => {
    const onChange = jest.fn();
    const view = renderFilter({
      groups: DEFAULT_ENABLED_GROUPS,
      onChange,
      onReset: jest.fn(),
    });

    openMenu();

    const transitions = screen.getByRole("menuitemcheckbox", {
      name: "Firing and resolved",
    });
    const comments = screen.getByRole("menuitemcheckbox", {
      name: "Comments",
    });
    expect(transitions).toHaveAttribute("aria-checked", "true");
    expect(comments).toHaveAttribute("aria-checked", "false");

    view.rerender(
      <AlertTimelineFilter
        groups={{ ...DEFAULT_ENABLED_GROUPS, comments: true }}
        onChange={onChange}
        onReset={jest.fn()}
      />
    );

    expect(transitions).toHaveAttribute("aria-checked", "true");
    expect(comments).toHaveAttribute("aria-checked", "true");
  });

  it("renders the menu inside the Headless UI portal root above the sidebar", () => {
    renderFilter({
      groups: DEFAULT_ENABLED_GROUPS,
      onChange: jest.fn(),
      onReset: jest.fn(),
    });

    openMenu();

    // The shared DropdownMenu portals under body and loses the z-index race
    // against the sidebar Headless UI Dialog. Headless UI renders this menu
    // into #headlessui-portal-root, whose z-index 55 in app/globals.css is
    // what stacks it above the sidebar panel; this assertion guards against
    // reintroducing a menu that lands outside that root.
    expect(
      screen.getByRole("menu").closest("#headlessui-portal-root")
    ).not.toBeNull();
  });

  it("toggles a disabled group through onChange and keeps the menu open", () => {
    const onChange = jest.fn();
    renderFilter({
      groups: DEFAULT_ENABLED_GROUPS,
      onChange,
      onReset: jest.fn(),
    });

    openMenu();
    fireEvent.click(screen.getByText("Comments"));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_ENABLED_GROUPS,
      comments: true,
    });
    // Toggling groups must not close the menu, so several groups can be
    // adjusted in one pass.
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(screen.getByText("Comments")).toBeInTheDocument();
  });

  it("toggles an enabled group off through onChange and keeps the menu open", () => {
    const onChange = jest.fn();
    renderFilter({
      groups: { ...DEFAULT_ENABLED_GROUPS },
      onChange,
      onReset: jest.fn(),
    });

    openMenu();
    fireEvent.click(screen.getByText("Firing and resolved"));

    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_ENABLED_GROUPS,
      transitions: false,
    });
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  // The real event flow for menu keys: the keydown lands on the focused
  // role="menu" container while aria-activedescendant names the active
  // item; the item button never receives keyboard events itself.
  const activeGroupId = () => {
    const menu = screen.getByRole("menu");
    const activeId = menu.getAttribute("aria-activedescendant");
    expect(activeId).toBeTruthy();
    return document.getElementById(activeId!)!.getAttribute("data-group-id");
  };

  it("toggles the active group with Enter on the menu container and keeps the menu open", () => {
    const onChange = jest.fn();
    renderFilter({
      groups: DEFAULT_ENABLED_GROUPS,
      onChange,
      onReset: jest.fn(),
    });

    openMenuWithKeyboard();

    // ArrowDown activation lands on the first registered group.
    expect(activeGroupId()).toBe(GROUPS[0].id);
    const activeId = screen
      .getByRole("menu")
      .getAttribute("aria-activedescendant");

    fireEvent.keyDown(screen.getByRole("menu"), { key: "Enter" });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_ENABLED_GROUPS,
      [GROUPS[0].id]: false,
    });
    // The menu stays open so several groups can be toggled in one pass.
    expect(
      screen.getByRole("button", { name: "Filter events" })
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    // The active item is preserved across the toggle.
    expect(screen.getByRole("menu").getAttribute("aria-activedescendant")).toBe(
      activeId
    );
  });

  it("toggles the active group with Space on the menu container and keeps the menu open", () => {
    const onChange = jest.fn();
    renderFilter({
      groups: DEFAULT_ENABLED_GROUPS,
      onChange,
      onReset: jest.fn(),
    });

    openMenuWithKeyboard();

    expect(activeGroupId()).toBe(GROUPS[0].id);
    const activeId = screen
      .getByRole("menu")
      .getAttribute("aria-activedescendant");

    fireEvent.keyDown(screen.getByRole("menu"), { key: " " });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_ENABLED_GROUPS,
      [GROUPS[0].id]: false,
    });
    expect(
      screen.getByRole("button", { name: "Filter events" })
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(screen.getByRole("menu").getAttribute("aria-activedescendant")).toBe(
      activeId
    );
  });

  it("keeps the library reset behavior for Enter without an active group item", () => {
    const onReset = jest.fn();
    renderFilter({
      groups: DEFAULT_ENABLED_GROUPS,
      onChange: jest.fn(),
      onReset,
    });

    // A plain click open leaves no active item.
    openMenu();
    expect(screen.getByRole("menu").getAttribute("aria-activedescendant")).toBe(
      null
    );

    fireEvent.keyDown(screen.getByRole("menu"), { key: "Enter" });

    // Nothing active to toggle: no group change fires, the menu closes as
    // Headless UI does by default.
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(onReset).not.toHaveBeenCalled();
  });

  it("closes the menu on Escape from the menu container and refocuses the trigger", () => {
    renderFilter({
      groups: DEFAULT_ENABLED_GROUPS,
      onChange: jest.fn(),
      onReset: jest.fn(),
    });

    openMenuWithKeyboard();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Filter events" })).toHaveFocus();
  });

  it("resets to the default groups through onReset and closes the menu", () => {
    const onReset = jest.fn();
    renderFilter({
      groups: { ...DEFAULT_ENABLED_GROUPS, comments: true },
      onChange: jest.fn(),
      onReset,
    });

    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Reset to default" }));

    expect(onReset).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
