import { act, renderHook } from "@testing-library/react";
import {
  DEFAULT_ALERT_VIEW_CONFIG,
  AlertViewConfig,
  parseAlertViewConfig,
  useAlertView,
} from "@/entities/alerts/model/useAlertView";

const storedKey = (preset: string) => `keephq-alert-view-${preset}`;

const makeConfig = (
  overrides: Partial<AlertViewConfig> = {}
): AlertViewConfig => ({
  version: 1,
  view: "table",
  sectionBy: null,
  ...overrides,
});

describe("useAlertView", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("exposes the default config when storage is empty", () => {
    const { result } = renderHook(() => useAlertView("feed"));
    const [config] = result.current;
    expect(config).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
  });

  it("reads a valid stored document for the preset", () => {
    const stored = makeConfig({ view: "cards", sectionBy: "labels.severity" });
    localStorage.setItem(storedKey("feed"), JSON.stringify(stored));

    const { result } = renderHook(() => useAlertView("feed"));
    const [config] = result.current;
    expect(config).toEqual(stored);
  });

  it("keeps presets isolated: cards set for one preset does not affect another", () => {
    localStorage.setItem(
      storedKey("feed"),
      JSON.stringify(makeConfig({ view: "cards" }))
    );

    const feed = renderHook(() => useAlertView("feed"));
    const myGroup = renderHook(() => useAlertView("my-group"));

    expect(feed.result.current[0].view).toBe("cards");
    expect(myGroup.result.current[0]).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
  });

  it("falls back to the default config on corrupt JSON", () => {
    localStorage.setItem(storedKey("feed"), "{not valid json");

    const { result } = renderHook(() => useAlertView("feed"));
    const [config] = result.current;
    expect(config).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
  });

  it("falls back to the default config on a version mismatch", () => {
    localStorage.setItem(
      storedKey("feed"),
      JSON.stringify({ ...makeConfig(), version: 2 })
    );

    const { result } = renderHook(() => useAlertView("feed"));
    const [config] = result.current;
    expect(config).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
  });

  it("falls back to the default config on an unknown view value", () => {
    localStorage.setItem(
      storedKey("feed"),
      JSON.stringify({ ...makeConfig(), view: "lanes" })
    );

    const { result } = renderHook(() => useAlertView("feed"));
    const [config] = result.current;
    expect(config).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
  });

  it("falls back to the default config on a non-string sectionBy", () => {
    localStorage.setItem(
      storedKey("feed"),
      JSON.stringify({ ...makeConfig(), sectionBy: 5 })
    );

    const { result } = renderHook(() => useAlertView("feed"));
    const [config] = result.current;
    expect(config).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
  });

  it("falls back to the default config on an empty sectionBy", () => {
    localStorage.setItem(
      storedKey("feed"),
      JSON.stringify({ ...makeConfig({ view: "cards" }), sectionBy: "" })
    );

    const { result } = renderHook(() => useAlertView("feed"));
    const [config] = result.current;
    expect(config).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
  });

  it("persists the setter value under keephq-alert-view-<preset>", () => {
    const { result } = renderHook(() => useAlertView("feed"));
    const [, setAlertView] = result.current;
    const next = makeConfig({ view: "cards", sectionBy: "labels.severity" });

    act(() => {
      setAlertView(next);
    });

    expect(
      JSON.parse(localStorage.getItem(storedKey("feed")) ?? "null")
    ).toEqual(next);
    expect(result.current[0]).toEqual(next);
  });

  it("treats a function passed as a value as invalid and stores the default config", () => {
    localStorage.setItem(
      storedKey("feed"),
      JSON.stringify(makeConfig({ view: "cards" }))
    );
    const { result } = renderHook(() => useAlertView("feed"));

    act(() => {
      // The setter takes the whole config; an updater function can only
      // reach it through an unchecked cast and must never be invoked.
      result.current[1](((current: AlertViewConfig) => current) as any);
    });

    expect(
      JSON.parse(localStorage.getItem(storedKey("feed")) ?? "null")
    ).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
    expect(result.current[0]).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
  });

  it("stores the default config when the setter receives an invalid value", () => {
    const { result } = renderHook(() => useAlertView("feed"));
    const invalid = { version: 1, view: "lanes" } as unknown as AlertViewConfig;

    act(() => {
      result.current[1](invalid);
    });

    expect(
      JSON.parse(localStorage.getItem(storedKey("feed")) ?? "null")
    ).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
    expect(result.current[0]).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
  });

  it("keeps the config identity stable across re-renders", () => {
    const { result, rerender } = renderHook(() => useAlertView("feed"));
    const first = result.current[0];
    rerender();
    expect(result.current[0]).toBe(first);
  });

  it("keeps the config identity stable across re-renders for a stored document", () => {
    localStorage.setItem(
      storedKey("feed"),
      JSON.stringify(makeConfig({ view: "cards" }))
    );
    const { result, rerender } = renderHook(() => useAlertView("feed"));
    const first = result.current[0];
    rerender();
    expect(result.current[0]).toBe(first);
  });
});

describe("parseAlertViewConfig", () => {
  it("strips unknown keys", () => {
    expect(
      parseAlertViewConfig({
        version: 1,
        view: "cards",
        sectionBy: "labels.severity",
        extra: "nope",
      })
    ).toEqual(makeConfig({ view: "cards", sectionBy: "labels.severity" }));
  });

  it("rejects garbage input", () => {
    expect(parseAlertViewConfig(null)).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
    expect(parseAlertViewConfig("nope")).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
    expect(parseAlertViewConfig(42)).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
  });

  it("rejects an empty sectionBy", () => {
    expect(
      parseAlertViewConfig(makeConfig({ view: "cards", sectionBy: "" }))
    ).toEqual(DEFAULT_ALERT_VIEW_CONFIG);
  });

  it("returns a fresh object on a parse failure", () => {
    const config = parseAlertViewConfig("null");
    expect(config).not.toBe(DEFAULT_ALERT_VIEW_CONFIG);

    // Mutating the returned object must not poison the shared constant.
    config.view = "cards";
    expect(parseAlertViewConfig("nope").view).toBe("table");
    expect(DEFAULT_ALERT_VIEW_CONFIG.view).toBe("table");
  });
});

describe("DEFAULT_ALERT_VIEW_CONFIG", () => {
  it("is exactly the default table document", () => {
    expect(DEFAULT_ALERT_VIEW_CONFIG).toEqual({
      version: 1,
      view: "table",
      sectionBy: null,
    });
  });
});
