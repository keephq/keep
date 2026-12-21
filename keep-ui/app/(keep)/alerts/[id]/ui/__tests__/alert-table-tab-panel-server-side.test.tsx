/**
 * Integration-style test for AlertTableTabPanelServerSide.
 *
 * Bug: in a user-created display group the "Format time" header menu wrote
 * the new format to the server-side column configuration, but the cells kept
 * the default timeago rendering because useAlertTableCols only read local
 * storage. The panel now feeds the usePresetColumnState values into the
 * columns, so groups behave like the Feed.
 */
import { render, renderHook, screen } from "@testing-library/react";
import { ColumnDef, flexRender } from "@tanstack/react-table";
import { AlertDto } from "@/entities/alerts/model";
import { Preset } from "@/entities/presets/model/types";
import { usePresetColumnState } from "@/entities/presets/model";
import AlertTableTabPanelServerSide from "../alert-table-tab-panel-server-side";
import { useLocalStorage } from "@/utils/hooks/useLocalStorage";

// Values the mocked usePresetColumnState returns; tests reassign them to
// simulate a settings change persisted through the shared SWR key.
let mockColumnState = {
  columnTimeFormats: {},
  columnListFormats: {},
  columnRenameMapping: {},
};

jest.mock("@/entities/presets/model", () => ({
  usePresetColumnState: jest.fn(() => mockColumnState),
}));

// jest.setup.ts replaces this barrel with only the useAlerts mock; provide
// the real leaf values (getTabsFromPreset, AlertKnownKeys) the panel needs.
// Loading the whole barrel via requireActual here trips a circular init
// between the barrel and useAlertTableTheme, so require the leaves directly.
jest.mock("@/entities/alerts/model", () => ({
  useAlerts: jest.fn(() => ({
    useErrorAlerts: jest.fn(() => ({ data: [] })),
  })),
  AlertKnownKeys: jest.requireActual("@/entities/alerts/model/types")
    .AlertKnownKeys,
  getTabsFromPreset: jest.requireActual(
    "@/entities/alerts/lib/getTabsFromPreset"
  ).getTabsFromPreset,
}));

jest.mock("@/utils/hooks/useLocalStorage", () => ({
  useLocalStorage: jest.fn((_key: string, initial: unknown) => [
    initial,
    jest.fn(),
  ]),
}));

jest.mock("@/utils/hooks/useProviders", () => ({
  useProviders: jest.fn(() => ({ data: undefined })),
}));

jest.mock("@/utils/hooks/useConfig", () => ({
  useConfig: jest.fn(() => ({ data: {} })),
}));

jest.mock("@/utils/hooks/useExpandedRows", () => ({
  useExpandedRows: jest.fn(() => ({ isRowExpanded: () => false })),
}));

jest.mock("@/entities/alerts/model/useAlertRowStyle", () => ({
  useAlertRowStyle: jest.fn(() => ["default"]),
}));

jest.mock("@/entities/alerts/model/useSeverityMapping", () => ({
  useSeverityMapping: jest.fn(() => ({ severityMapping: undefined })),
}));

jest.mock("@/features/alerts/alert-menu", () => ({
  AlertMenu: () => null,
}));

// Capture the columns the panel passes down to the table.
let capturedColumns: ColumnDef<AlertDto>[] = [];

jest.mock("@/widgets/alerts-table/ui/alert-table-server-side", () => ({
  AlertTableServerSide: (props: { columns: ColumnDef<AlertDto>[] }) => {
    capturedColumns = props.columns;
    return null;
  },
}));

jest.mock("@/utils/hooks/usePusher", () => ({
  useWebsocket: jest.fn().mockReturnValue({
    bind: jest.fn(),
    unbind: jest.fn(),
  }),
}));

const GROUP_PRESET: Preset = {
  id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  name: "my-group",
  options: [],
  is_private: false,
  is_noisy: false,
  counter_shows_firing_only: false,
  should_do_noise_now: false,
  alerts_count: 0,
  tags: [],
};

const baseProps = {
  initialFacets: [],
  alerts: [],
  alertsTotalCount: 0,
  facetsCel: null,
  facetsPanelRefreshToken: undefined,
  isAsyncLoading: false,
  setTicketModalAlert: jest.fn(),
  setCommentsModalAlert: jest.fn(),
  setRunWorkflowModalAlert: jest.fn(),
  setDismissModalAlert: jest.fn(),
  setChangeStatusAlert: jest.fn(),
  mutateAlerts: jest.fn(),
};

const TEST_DATE = new Date("2024-01-15T10:30:00.000Z");
const ISO_STRING = "2024-01-15T10:30:00.000Z";

const findColumn = (columns: ColumnDef<AlertDto>[], id: string) =>
  columns.find((column) => column.id === id)!;

const renderLastReceivedCell = () =>
  render(
    flexRender(
      findColumn(capturedColumns, "lastReceived").cell as any,
      {
        getValue: () => TEST_DATE,
        column: { id: "lastReceived" },
        row: { original: {} as AlertDto },
      } as any
    )
  );

describe("AlertTableTabPanelServerSide column formats", () => {
  it("feeds the server-side column formats into the table columns and updates on change", () => {
    mockColumnState = {
      columnTimeFormats: { lastReceived: "local" },
      columnListFormats: {},
      columnRenameMapping: {},
    };
    (usePresetColumnState as unknown as jest.Mock).mockImplementation(
      () => mockColumnState
    );

    const { rerender, unmount } = render(
      <AlertTableTabPanelServerSide
        {...(baseProps as any)}
        preset={GROUP_PRESET}
      />
    );

    // backend presets must enable the backend column configuration
    expect(usePresetColumnState).toHaveBeenCalledWith({
      presetName: GROUP_PRESET.name,
      presetId: GROUP_PRESET.id,
      useBackend: true,
    });

    let view = renderLastReceivedCell();
    expect(screen.getByText(TEST_DATE.toLocaleString())).toBeTruthy();
    view.unmount();

    // settings menu PUTs the new format; the shared SWR key updates the state
    mockColumnState = {
      columnTimeFormats: { lastReceived: "iso" },
      columnListFormats: {},
      columnRenameMapping: {},
    };
    rerender(
      <AlertTableTabPanelServerSide
        {...(baseProps as any)}
        preset={GROUP_PRESET}
      />
    );

    view = renderLastReceivedCell();
    expect(screen.getByText(ISO_STRING)).toBeTruthy();
    view.unmount();
    unmount();
  });

  it("keeps static presets on the local storage column state", () => {
    mockColumnState = {
      columnTimeFormats: {},
      columnListFormats: {},
      columnRenameMapping: {},
    };
    (usePresetColumnState as unknown as jest.Mock).mockImplementation(
      () => mockColumnState
    );

    const feedPreset: Preset = {
      ...GROUP_PRESET,
      id: "11111111-1111-1111-1111-111111111111",
      name: "feed",
    };

    render(
      <AlertTableTabPanelServerSide
        {...(baseProps as any)}
        preset={feedPreset}
      />
    );

    expect(usePresetColumnState).toHaveBeenLastCalledWith({
      presetName: "feed",
      presetId: "11111111-1111-1111-1111-111111111111",
      useBackend: false,
    });
  });
});
