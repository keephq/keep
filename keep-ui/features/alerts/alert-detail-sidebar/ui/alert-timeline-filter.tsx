import React from "react";
import { Menu, MenuButton, MenuItem, MenuItems } from "@headlessui/react";
import clsx from "clsx";
import {
  AdjustmentsHorizontalIcon,
  ArrowUturnLeftIcon,
  CheckIcon,
} from "@heroicons/react/24/outline";
import { EnabledGroups, GROUPS } from "../lib/timeline-groups";
import "@/shared/ui/DropdownMenu/DropdownMenu.css";

// Why Headless UI Menu and not the shared DropdownMenu: the alert detail
// sidebar is a Headless UI Dialog whose panel is portaled into
// #headlessui-portal-root (z-index 55, see app/globals.css). DropdownMenu
// portals to a plain div under body, so inside the sidebar its menu is
// painted behind the dialog panel and cannot be clicked. MenuItems renders
// into the same #headlessui-portal-root, above the sidebar panel.
// The root must render an element: with Sentry's prop instrumentation a
// prop-less Menu renders a Fragment and crashes the page (Headless UI
// cannot forward the data-* props onto a Fragment).

// Headless UI 2.2.0 MenuItem hard-codes role="menuitem" in the props it
// merges onto the rendered element, and its mergeProps lets those library
// props overwrite a role passed from the outside. The checkbox semantics
// are therefore applied through a ref callback, which runs after React has
// committed the library's role attribute, so role="menuitemcheckbox" wins
// without a re-render fight (aria-checked, in contrast, is forwarded
// untouched by the library).
const setCheckboxItemRole = (element: HTMLElement | null) => {
  if (element) {
    element.setAttribute("role", "menuitemcheckbox");
  }
};

type AlertTimelineFilterProps = {
  groups: EnabledGroups;
  onChange: (groups: EnabledGroups) => void;
  onReset: () => void;
};

export const AlertTimelineFilter: React.FC<AlertTimelineFilterProps> = ({
  groups,
  onChange,
  onReset,
}) => {
  const handleToggle = (groupId: string) => {
    onChange({ ...groups, [groupId]: !groups[groupId] });
  };

  const itemClassName = (focused: boolean) =>
    clsx("DropdownMenuItem", focused && "bg-slate-100");

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    // Headless UI keeps focus on the role="menu" container (tabIndex 0) and
    // tracks the active item through aria-activedescendant, so Enter and
    // Space are dispatched on the container, never on the item button. Its
    // own keydown handler would close the menu, click the active item and
    // refocus the button; useRender chains theirProps handlers before
    // library handlers and skips the rest of the chain once defaultPrevented
    // is set, so preventing the default here toggles the group in place and
    // keeps the menu open.
    const activeId = event.currentTarget.getAttribute("aria-activedescendant");
    const activeGroupId = activeId
      ? document.getElementById(activeId)?.getAttribute("data-group-id")
      : null;
    if (!activeGroupId) {
      // No active group item (no item focused, or the reset item is
      // active): keep the default Headless UI behavior.
      return;
    }
    event.preventDefault();
    handleToggle(activeGroupId);
  };

  return (
    <Menu as="div" className="flex items-center">
      <MenuButton
        title="Filter events"
        aria-label="Filter events"
        className="DropdownMenuButton group text-gray-500 group-hover:text-orange-500"
      >
        <AdjustmentsHorizontalIcon className="w-4 h-4 text-gray-500 group-hover:text-orange-500" />
      </MenuButton>
      <MenuItems
        anchor="bottom end"
        className="DropdownMenu"
        onKeyDown={handleMenuKeyDown}
      >
        {GROUPS.map((group) => (
          <MenuItem key={group.id}>
            {({ focus }) => (
              // The menuitemcheckbox role is applied imperatively through
              // the ref below because Headless UI overwrites a role prop;
              // the lint rule cannot see that role, hence the suppression.
              // eslint-disable-next-line jsx-a11y/role-supports-aria-props
              <button
                type="button"
                className={itemClassName(focus)}
                aria-checked={Boolean(groups[group.id])}
                // Lets the MenuItems keydown handler resolve the active
                // item (named by aria-activedescendant) back to a group.
                data-group-id={group.id}
                ref={setCheckboxItemRole}
                onClick={(event) => {
                  // Headless UI closes the menu from its own click handler
                  // and skips the remaining handlers in the chain once
                  // defaultPrevented is set, so preventing the default here
                  // keeps the menu open while groups are toggled.
                  event.preventDefault();
                  handleToggle(group.id);
                }}
              >
                {groups[group.id] && (
                  <CheckIcon
                    className="w-4 h-4"
                    data-testid="icon-check"
                    aria-hidden="true"
                  />
                )}
                {group.label}
              </button>
            )}
          </MenuItem>
        ))}
        <MenuItem>
          {({ focus }) => (
            <button
              type="button"
              className={itemClassName(focus)}
              onClick={onReset}
            >
              <ArrowUturnLeftIcon className="w-4 h-4" aria-hidden="true" />
              Reset to default
            </button>
          )}
        </MenuItem>
      </MenuItems>
    </Menu>
  );
};
