"use client";

import { z } from "zod";
import { useLocalStorage } from "@/utils/hooks/useLocalStorage";
import {
  getContrastText,
  hashHue,
  hexToHsl,
  hslToRgb,
  normalizeHex,
  LabelColor,
} from "@/shared/lib/color-utils";

export type LabelColorRuleMode = "values" | "unique";

export interface LabelColorRule {
  id: string;
  label: string; // label key, for example "severity"
  mode: LabelColorRuleMode;
  values: Record<string, string>; // values mode: value -> "#rrggbb"
  fallback: string | null; // values mode: color for values outside the list
}

export interface LabelColorConfig {
  version: 1;
  style: "solid" | "soft";
  rules: LabelColorRule[];
}

// useLocalStorage adds the "keephq-" prefix, so the stored key is
// "keephq-label-color-rules".
export const LABEL_COLORS_STORAGE_KEY = "label-color-rules";

export const DEFAULT_LABEL_COLOR_CONFIG: LabelColorConfig = {
  version: 1,
  style: "solid",
  rules: [],
};

const labelColorRuleSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  mode: z.enum(["values", "unique"]),
  values: z.record(z.string(), z.string()),
  fallback: z.string().nullable(),
});

const labelColorConfigSchema = z.object({
  version: z.literal(1),
  style: z.enum(["solid", "soft"]),
  rules: z.array(labelColorRuleSchema),
});

/**
 * Validates a stored document. Returns null for anything that does not
 * match the current schema, so callers can fall back to the default.
 */
export function parseLabelColorConfig(raw: unknown): LabelColorConfig | null {
  const result = labelColorConfigSchema.safeParse(raw);
  return result.success ? result.data : null;
}

export function useLabelColors(): readonly [
  LabelColorConfig,
  (
    next: LabelColorConfig | ((prev: LabelColorConfig) => LabelColorConfig)
  ) => void,
] {
  const [storedConfig, setStoredConfig] = useLocalStorage<LabelColorConfig>(
    LABEL_COLORS_STORAGE_KEY,
    DEFAULT_LABEL_COLOR_CONFIG
  );

  // The stored document can be corrupt or written by another version;
  // components must never see anything but a valid config.
  const config =
    parseLabelColorConfig(storedConfig) ?? DEFAULT_LABEL_COLOR_CONFIG;

  return [config, setStoredConfig] as const;
}

/**
 * Resolves the color for one label=value pair from the user rules.
 * The first rule with a matching label key wins.
 */
export function resolveLabelColor(
  config: LabelColorConfig,
  label: string,
  value: string
): LabelColor | null {
  const rule = config.rules.find((candidate) => candidate.label === label);
  if (!rule) {
    return null;
  }

  if (rule.mode === "values") {
    const hex =
      normalizeHex(rule.values[value] ?? "") ??
      normalizeHex(rule.fallback ?? "");
    if (!hex) {
      return null;
    }
    return buildColor(config.style, { hex });
  }

  return buildColor(config.style, { hue: hashHue(`${label}=${value}`) });
}

// A rule color is either a user-picked hex or a hue derived in unique mode.
type ColorSource = { hex: string } | { hue: number };

function buildColor(style: "solid" | "soft", source: ColorSource): LabelColor {
  if (style === "soft") {
    if ("hex" in source) {
      const { h, s } = hexToHsl(source.hex);
      // hexToHsl reports hue 0 for gray, which would render a pinkish
      // badge; a gray source color keeps saturation 0 in soft style.
      if (s === 0) {
        return {
          background: "hsl(0, 0%, 92%)",
          text: "hsl(0, 0%, 30%)",
          border: "hsl(0, 0%, 75%)",
        };
      }
      return {
        background: `hsl(${h}, 82%, 92%)`,
        text: `hsl(${h}, 55%, 30%)`,
        border: `hsl(${h}, 55%, 75%)`,
      };
    }
    const h = source.hue;
    return {
      background: `hsl(${h}, 82%, 92%)`,
      text: `hsl(${h}, 55%, 30%)`,
      border: `hsl(${h}, 55%, 75%)`,
    };
  }

  if ("hex" in source) {
    return {
      background: source.hex,
      text: getContrastText(source.hex),
      border: null,
    };
  }

  // The generated solid background has no hex form, so pick the text
  // color by WCAG contrast against its rgb hex equivalent.
  const h = source.hue;
  const { r, g, b } = hslToRgb(h, 58, 54);
  const rgbHex = `#${toHexDigit(r)}${toHexDigit(g)}${toHexDigit(b)}`;
  return {
    background: `hsl(${h}, 58%, 54%)`,
    text: getContrastText(rgbHex),
    border: null,
  };
}

function toHexDigit(channel: number): string {
  return channel.toString(16).padStart(2, "0");
}
