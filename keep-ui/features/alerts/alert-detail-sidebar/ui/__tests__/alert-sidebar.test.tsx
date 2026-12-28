import React from "react";
import { render } from "@testing-library/react";
import { AlertSidebar } from "../alert-sidebar";
import { AlertMenu } from "@/features/alerts/alert-menu";
import { type AlertDto } from "@/entities/alerts/model";

// The sidebar forwards the comments modal setter to AlertMenu; stub the menu
// itself and assert on the received props.
jest.mock("@/features/alerts/alert-menu", () => ({
  AlertMenu: jest.fn(() => null),
}));

jest.mock("@/entities/alerts/model/useAlerts", () => ({
  useAlerts: () => ({
    useAlertAudit: () => ({ data: [], isLoading: false, mutate: jest.fn() }),
  }),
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

jest.mock("../alert-timeline", () => ({
  AlertTimeline: () => null,
}));
jest.mock("../alert-sidebar-incidents", () => ({
  default: () => null,
}));

const alertFixture = {
  id: "alert-1",
  fingerprint: "fp-1",
  name: "CPU alert",
  source: ["prometheus"],
} as AlertDto;

describe("AlertSidebar comments wiring", () => {
  it("forwards setCommentsModalAlert to the sidebar action menu", () => {
    const setCommentsModalAlert = jest.fn();

    render(
      <AlertSidebar
        isOpen={true}
        toggle={() => {}}
        alert={alertFixture}
        setIsIncidentSelectorOpen={() => {}}
        setCommentsModalAlert={setCommentsModalAlert}
      />
    );

    const props = (AlertMenu as jest.Mock).mock.calls.at(-1)?.[0] ?? {};
    expect(props.isInSidebar).toBe(true);
    expect(props.setCommentsModalAlert).toBe(setCommentsModalAlert);
  });

  it("omits the comments setter when it is not provided", () => {
    render(
      <AlertSidebar
        isOpen={true}
        toggle={() => {}}
        alert={alertFixture}
        setIsIncidentSelectorOpen={() => {}}
      />
    );

    const props = (AlertMenu as jest.Mock).mock.calls.at(-1)?.[0] ?? {};
    expect(props.setCommentsModalAlert).toBeUndefined();
  });
});
