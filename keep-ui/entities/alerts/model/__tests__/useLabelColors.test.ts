import { act, renderHook } from "@testing-library/react";
import {
  DEFAULT_LABEL_COLOR_CONFIG,
  LABEL_COLORS_STORAGE_KEY,
  LabelColorConfig,
  LabelColorRule,
  parseLabelColorConfig,
  resolveLabelColor,
  useLabelColors,
} from "@/entities/alerts/model/useLabelColors";
import {
  getContrastRatio,
  getContrastText,
  hashHue,
  hslToRgb,
} from "@/shared/lib/color-utils";

const storedKey = `keephq-${LABEL_COLORS_STORAGE_KEY}`;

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

describe("useLabelColors", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("exposes the default config when storage is empty", () => {
    const { result } = renderHook(() => useLabelColors());
    const [config] = result.current;
    expect(config).toEqual(DEFAULT_LABEL_COLOR_CONFIG);
  });

  it("exposes a valid stored document", () => {
    const stored = makeConfig({
      style: "soft",
      rules: [makeRule({ values: { critical: "#ff0000" } })],
    });
    localStorage.setItem(storedKey, JSON.stringify(stored));

    const { result } = renderHook(() => useLabelColors());
    const [config] = result.current;
    expect(config).toEqual(stored);
  });

  it("falls back to the default config on a version mismatch", () => {
    localStorage.setItem(
      storedKey,
      JSON.stringify({ ...makeConfig(), version: 2 })
    );

    const { result } = renderHook(() => useLabelColors());
    const [config] = result.current;
    expect(config).toEqual(DEFAULT_LABEL_COLOR_CONFIG);
  });

  it("falls back to the default config on corrupt JSON", () => {
    localStorage.setItem(storedKey, "{not valid json");

    const { result } = renderHook(() => useLabelColors());
    const [config] = result.current;
    expect(config).toEqual(DEFAULT_LABEL_COLOR_CONFIG);
  });

  it("persists the setter value under keephq-label-color-rules", () => {
    const { result } = renderHook(() => useLabelColors());
    const [, setConfig] = result.current;
    const next = makeConfig({
      style: "soft",
      rules: [makeRule({ values: { critical: "#ff0000" } })],
    });

    act(() => {
      setConfig(next);
    });

    expect(JSON.parse(localStorage.getItem(storedKey) ?? "null")).toEqual(next);
    expect(result.current[0]).toEqual(next);
  });
});

describe("parseLabelColorConfig", () => {
  it("accepts the default config", () => {
    expect(parseLabelColorConfig(DEFAULT_LABEL_COLOR_CONFIG)).toEqual(
      DEFAULT_LABEL_COLOR_CONFIG
    );
  });

  it("accepts a full valid document", () => {
    const config = makeConfig({
      style: "soft",
      rules: [makeRule({ mode: "unique", fallback: "#00ff00" })],
    });
    expect(parseLabelColorConfig(config)).toEqual(config);
  });

  it("rejects rules that are not an array", () => {
    expect(
      parseLabelColorConfig({ version: 1, style: "solid", rules: "nope" })
    ).toBeNull();
  });

  it("rejects a rule without a label", () => {
    const rule = makeRule();
    delete (rule as Partial<LabelColorRule>).label;
    expect(
      parseLabelColorConfig(makeConfig({ rules: [rule as LabelColorRule] }))
    ).toBeNull();
  });

  it("rejects garbage input", () => {
    expect(parseLabelColorConfig(null)).toBeNull();
    expect(parseLabelColorConfig("nope")).toBeNull();
    expect(parseLabelColorConfig(42)).toBeNull();
  });
});

describe("resolveLabelColor", () => {
  it("returns null when no rule matches the label", () => {
    expect(
      resolveLabelColor(DEFAULT_LABEL_COLOR_CONFIG, "severity", "critical")
    ).toBeNull();
  });

  it("returns the mapped color in values mode", () => {
    const config = makeConfig({
      rules: [makeRule({ values: { critical: "#ff0000" } })],
    });
    expect(resolveLabelColor(config, "severity", "critical")).toEqual({
      background: "#ff0000",
      // White reaches only about 4.0:1 on pure red, black about 5.3:1.
      text: "#000000",
      border: null,
    });
  });

  it("returns the fallback when the value is not mapped", () => {
    const config = makeConfig({
      rules: [
        makeRule({ values: { critical: "#ff0000" }, fallback: "#00ff00" }),
      ],
    });
    expect(resolveLabelColor(config, "severity", "warning")).toEqual({
      background: "#00ff00",
      text: "#1f2937",
      border: null,
    });
  });

  it("ignores a non-hex value and applies the fallback", () => {
    const config = makeConfig({
      rules: [
        makeRule({ values: { critical: "not-a-color" }, fallback: "#00ff00" }),
      ],
    });
    expect(resolveLabelColor(config, "severity", "critical")?.background).toBe(
      "#00ff00"
    );
  });

  it("returns null when neither the value nor the fallback is a valid hex", () => {
    const config = makeConfig({
      rules: [
        makeRule({ values: { critical: "not-a-color" }, fallback: "red" }),
      ],
    });
    expect(resolveLabelColor(config, "severity", "critical")).toBeNull();
  });

  it("prefers the first matching rule", () => {
    const config = makeConfig({
      rules: [
        makeRule({ id: "first", values: { critical: "#ff0000" } }),
        makeRule({ id: "second", values: { critical: "#00ff00" } }),
      ],
    });
    expect(resolveLabelColor(config, "severity", "critical")?.background).toBe(
      "#ff0000"
    );
  });

  it("is stable in unique mode for the same label and value", () => {
    const config = makeConfig({
      rules: [makeRule({ label: "cluster", mode: "unique" })],
    });
    expect(resolveLabelColor(config, "cluster", "prod-1")).toEqual(
      resolveLabelColor(config, "cluster", "prod-1")
    );
  });

  it("gives different backgrounds for two distinct values in unique mode", () => {
    const config = makeConfig({
      rules: [makeRule({ label: "cluster", mode: "unique" })],
    });
    const valueA = "a";
    let valueB = "b";
    while (hashHue(`cluster=${valueB}`) === hashHue(`cluster=${valueA}`)) {
      valueB += "b";
    }

    const colorA = resolveLabelColor(config, "cluster", valueA);
    const colorB = resolveLabelColor(config, "cluster", valueB);
    expect(colorA?.background).toBe(
      `hsl(${hashHue(`cluster=${valueA}`)}, 58%, 54%)`
    );
    expect(colorB?.background).toBe(
      `hsl(${hashHue(`cluster=${valueB}`)}, 58%, 54%)`
    );
    expect(colorA?.background).not.toBe(colorB?.background);
  });

  it("produces the exact solid strings for a known hue", () => {
    const config = makeConfig({
      rules: [makeRule({ label: "cluster", mode: "unique" })],
    });
    const hue = hashHue("cluster=prod-1");
    const { r, g, b } = hslToRgb(hue, 58, 54);
    const rgbHex =
      `#${r.toString(16).padStart(2, "0")}` +
      `${g.toString(16).padStart(2, "0")}` +
      `${b.toString(16).padStart(2, "0")}`;

    expect(resolveLabelColor(config, "cluster", "prod-1")).toEqual({
      background: `hsl(${hue}, 58%, 54%)`,
      text: getContrastText(rgbHex),
      border: null,
    });
  });

  it("reaches AA contrast for every hue of the generated mode", () => {
    const config = makeConfig({
      rules: [makeRule({ label: "cluster", mode: "unique" })],
    });
    // One value per hue: the generated mode hashes the value into a hue,
    // so sweeping all hues sweeps the whole color space it uses.
    const valueByHue = new Map<number, string>();
    for (let i = 0; i < 10000 && valueByHue.size < 360; i++) {
      const value = `value-${i}`;
      const hue = hashHue(`cluster=${value}`);
      if (!valueByHue.has(hue)) {
        valueByHue.set(hue, value);
      }
    }
    expect(valueByHue.size).toBe(360);
    for (const [hue, value] of valueByHue) {
      const color = resolveLabelColor(config, "cluster", value);
      expect(color?.background).toBe(`hsl(${hue}, 58%, 54%)`);
      // The text color is picked against the 8-bit rgb form of the HSL
      // background, so that is what the contrast is measured against.
      const { r, g, b } = hslToRgb(hue, 58, 54);
      const rgbHex =
        `#${r.toString(16).padStart(2, "0")}` +
        `${g.toString(16).padStart(2, "0")}` +
        `${b.toString(16).padStart(2, "0")}`;
      expect(
        getContrastRatio(color?.text ?? "", rgbHex)
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("produces the exact soft strings for a known hue", () => {
    const config = makeConfig({
      style: "soft",
      rules: [makeRule({ label: "cluster", mode: "unique" })],
    });
    const hue = hashHue("cluster=prod-1");

    expect(resolveLabelColor(config, "cluster", "prod-1")).toEqual({
      background: `hsl(${hue}, 82%, 92%)`,
      text: `hsl(${hue}, 55%, 30%)`,
      border: `hsl(${hue}, 55%, 75%)`,
    });
  });

  it("derives the soft hue from a hex color", () => {
    const config = makeConfig({
      style: "soft",
      rules: [makeRule({ values: { critical: "#ff0000" } })],
    });
    expect(resolveLabelColor(config, "severity", "critical")).toEqual({
      background: "hsl(0, 82%, 92%)",
      text: "hsl(0, 55%, 30%)",
      border: "hsl(0, 55%, 75%)",
    });
  });

  it("keeps a gray source color gray in soft style", () => {
    const config = makeConfig({
      style: "soft",
      rules: [makeRule({ values: { x: "#808080" } })],
    });
    expect(resolveLabelColor(config, "severity", "x")).toEqual({
      background: "hsl(0, 0%, 92%)",
      text: "hsl(0, 0%, 30%)",
      border: "hsl(0, 0%, 75%)",
    });
  });
});
