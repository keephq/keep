import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { AlertSidebar } from "../alert-sidebar";
import { type AlertDto } from "@/entities/alerts/model";
import {
  DEFAULT_ENABLED_GROUPS,
  EnabledGroups,
  GROUPS,
} from "../../lib/timeline-groups";

// The real timeline component, rendered only by the filter integration
// tests; the default mock keeps the comments-wiring tests light.
const MockRealTimeline = jest.requireActual("../alert-timeline").AlertTimeline;
let mockRenderRealTimeline = false;
jest.mock("../alert-timeline", () => ({
  AlertTimeline: (props: any) =>
    mockRenderRealTimeline ? <MockRealTimeline {...props} /> : null,
}));

// Chrono pulls a heavy timeline widget; the tests only need the entries.
jest.mock("react-chrono", () => ({
  Chrono: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="chrono-mock">{children}</div>
  ),
}));

// Pulls next/image and useProviders; the icon itself is irrelevant here.
jest.mock("@/components/ui/DynamicProviderIcon", () => ({
  DynamicImageProviderIcon: () => <div data-testid="provider-icon" />,
}));

const mockAuditData: any[] = [];
const mockUseAlertAudit = jest.fn(
  (_fingerprint: string, _options?: unknown, _query?: string) => ({
    data: mockAuditData,
    isLoading: false,
    mutate: jest.fn(),
  })
);
jest.mock("@/entities/alerts/model/useAlerts", () => ({
  useAlerts: () => ({ useAlertAudit: mockUseAlertAudit }),
}));

// Without a config the sidebar skips the timeline card entirely.
jest.mock("@/utils/hooks/useConfig", () => ({
  useConfig: () => ({ data: { ALERT_SIDEBAR_FIELDS: ["timeline"] } }),
}));

// Stub the sidebar action menu: its own dependencies are irrelevant here.
jest.mock("@/features/alerts/alert-menu", () => ({
  AlertMenu: jest.fn(() => null),
}));

jest.mock("@/utils/hooks/useProviders", () => ({
  useProviders: () => ({ data: { installed_providers: [] } }),
}));

// The sidebar fields lib pulls FormattedContent -> react-markdown, which
// ships ESM only.
jest.mock("@/shared/ui/FormattedContent/FormattedContent", () => ({
  FormattedContent: () => null,
}));

// Topology imports pull cytoscape; the sidebar only needs them as stubs.
jest.mock("@/app/(keep)/topology/ui/map", () => ({
  TopologyMap: () => null,
}));
jest.mock("@/app/(keep)/topology/TopologySearchContext", () => ({
  TopologySearchProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
jest.mock("../alert-sidebar-incidents", () => ({
  default: () => null,
}));

const alertFixture = {
  id: "alert-1",
  fingerprint: "fp-1",
  name: "CPU alert",
  source: ["prometheus"],
  lastReceived: new Date("2026-01-01T00:00:00Z"),
} as AlertDto;

const renderSidebar = () =>
  render(
    <AlertSidebar
      isOpen={true}
      toggle={() => {}}
      alert={alertFixture}
      setIsIncidentSelectorOpen={() => {}}
    />
  );

const setStoredGroups = (groups: EnabledGroups) =>
  window.localStorage.setItem("keephq-timeline-groups", JSON.stringify(groups));

const setAuditData = (events: any[]) => {
  mockAuditData.splice(0, mockAuditData.length, ...events);
};

const auditEvent = (
  id: string,
  action: string,
  extra: Record<string, unknown> = {}
) => ({
  id,
  user_id: "user",
  action,
  description: "",
  timestamp: "2026-01-02T00:00:00Z",
  fingerprint: "fp-1",
  ...extra,
});

const lastQuery = () =>
  new URLSearchParams(mockUseAlertAudit.mock.calls.at(-1)?.[2] ?? "");

describe("AlertSidebar timeline filter", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockUseAlertAudit.mockClear();
    mockRenderRealTimeline = true;
    setAuditData([]);
  });

  it("requests the audit with the enabled groups and limit 500", () => {
    renderSidebar();

    expect(mockUseAlertAudit).toHaveBeenLastCalledWith(
      "fp-1",
      { revalidateOnFocus: false },
      expect.any(String)
    );
    expect(lastQuery().get("groups")).toBe("transitions");
    expect(lastQuery().get("limit")).toBe("500");
  });

  it("respects groups stored in localStorage when building the query", () => {
    setStoredGroups({
      ...DEFAULT_ENABLED_GROUPS,
      transitions: false,
      comments: true,
    });

    renderSidebar();

    expect(lastQuery().get("groups")).toBe("comments");
    expect(lastQuery().get("limit")).toBe("500");
  });

  it("sends no audit request when every group is disabled", () => {
    setStoredGroups(
      Object.fromEntries(GROUPS.map((group) => [group.id, false]))
    );

    renderSidebar();

    // A null query keeps the SWR key null, so no fetch happens.
    expect(mockUseAlertAudit).toHaveBeenLastCalledWith(
      "fp-1",
      { revalidateOnFocus: false },
      null
    );
    expect(
      screen.getByText("No events in the selected groups")
    ).toBeInTheDocument();
  });

  it("changes the query when a group is toggled in the filter menu", () => {
    renderSidebar();

    expect(lastQuery().get("groups")).toBe("transitions");

    // The filter is a Headless UI MenuButton toggling on click.
    fireEvent.click(screen.getByRole("button", { name: "Filter events" }));
    fireEvent.click(screen.getByText("Comments"));

    expect(lastQuery().get("groups")).toBe("transitions,comments");
    expect(lastQuery().get("limit")).toBe("500");
  });

  it("keeps the filter menu open when the toggled group changes the audit data", () => {
    setAuditData([auditEvent("1", "alert was triggered")]);
    const view = renderSidebar();

    fireEvent.click(screen.getByRole("button", { name: "Filter events" }));
    fireEvent.click(screen.getByText("Other status changes"));

    // The toggle re-queries the audit with the new groups; the response has
    // a different number of events.
    expect(lastQuery().get("groups")).toBe("transitions,status");
    setAuditData([
      auditEvent("1", "alert was triggered"),
      auditEvent("2", "status changed"),
    ]);
    view.rerender(
      <AlertSidebar
        isOpen={true}
        toggle={() => {}}
        alert={alertFixture}
        setIsIncidentSelectorOpen={() => {}}
      />
    );

    // The timeline card must not remount on the new data length: the filter
    // menu lives inside it and would be re-created closed.
    expect(
      screen.getByRole("button", { name: "Filter events" })
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(screen.getByText("Other status changes")).toBeInTheDocument();
  });

  it("renders every received event without client-side group filtering", () => {
    // The backend applies the group filter in SQL before the limit, so the
    // timeline renders whatever comes back, even rows outside the requested
    // groups.
    setStoredGroups({
      ...DEFAULT_ENABLED_GROUPS,
      transitions: false,
      comments: true,
    });
    setAuditData([
      auditEvent("1", "alert was triggered", { status: "firing" }),
    ]);

    renderSidebar();

    expect(screen.getByText("alert was triggered")).toBeInTheDocument();
  });

  it("shows the empty state with a shortcut for an empty response with a partial filter", () => {
    renderSidebar();

    expect(
      screen.getByText("No events in the selected groups")
    ).toBeInTheDocument();

    fireEvent.click(screen.getByText("Show all groups"));

    // Every group is enabled now, so all their ids are requested.
    expect(lastQuery().get("groups")).toBe(
      GROUPS.map((group) => group.id).join(",")
    );
    expect(lastQuery().get("limit")).toBe("500");
  });

  it("keeps the synthetic entry for an empty response with all groups enabled", () => {
    setStoredGroups(Object.fromEntries(GROUPS.map((g) => [g.id, true])));

    renderSidebar();

    expect(screen.getByText("alert is triggered")).toBeInTheDocument();
    expect(
      screen.queryByText("No events in the selected groups")
    ).not.toBeInTheDocument();
  });

  it("shows the window banner only when the response fills the limit", () => {
    setAuditData(
      Array.from({ length: 500 }, (_, index) =>
        auditEvent(`event-${index}`, "alert was triggered", {
          status: "firing",
        })
      )
    );

    renderSidebar();

    const banner = screen.getByTestId("timeline-window-banner");
    expect(banner).toBeInTheDocument();
    expect(banner.textContent).toContain(
      "Showing the latest 500 matching events"
    );
    expect(banner.textContent).toContain("Older matching events are not shown");
  });

  it("does not show the window banner below the limit", () => {
    setAuditData(
      Array.from({ length: 499 }, (_, index) =>
        auditEvent(`event-${index}`, "alert was triggered", {
          status: "firing",
        })
      )
    );

    renderSidebar();

    expect(
      screen.queryByTestId("timeline-window-banner")
    ).not.toBeInTheDocument();
  });
});
