"use client";

import { z } from "zod";
import { useCallback, useMemo } from "react";
import { useLocalStorage } from "@/utils/hooks/useLocalStorage";

export type AlertView = "table" | "cards";

export interface AlertViewConfig {
  version: 1;
  view: AlertView;
  // Column id the Cards view is split by, for example "labels.severity".
  // Null means no sections.
  sectionBy: string | null;
}

// useLocalStorage adds the "keephq-" prefix, so the stored key is
// "keephq-alert-view-<presetName>".
export const ALERT_VIEW_STORAGE_KEY_PREFIX = "alert-view-";

export const DEFAULT_ALERT_VIEW_CONFIG: AlertViewConfig = {
  version: 1,
  view: "table",
  sectionBy: null,
};

const alertViewConfigSchema = z.object({
  version: z.literal(1),
  view: z.enum(["table", "cards"]),
  // An empty string is not a column id.
  sectionBy: z.string().min(1).nullable(),
});

/**
 * Validates a stored document. Anything that is not a valid v1 document
 * (another version, unknown view, wrong types, empty sectionBy) falls back
 * to the default (table) view. Unknown keys are dropped. On failure a copy
 * of the default is returned, so callers cannot mutate the shared constant.
 */
export function parseAlertViewConfig(raw: unknown): AlertViewConfig {
  const result = alertViewConfigSchema.safeParse(raw);
  return result.success ? result.data : { ...DEFAULT_ALERT_VIEW_CONFIG };
}

export type SetAlertView = (next: AlertViewConfig) => void;

/**
 * Reads and writes the per-preset alert view setting. The setter takes the
 * whole config; callers spread the current one to change a single field.
 */
export function useAlertView(
  presetName: string
): readonly [AlertViewConfig, SetAlertView] {
  const [storedConfig, setStoredConfig] = useLocalStorage<unknown>(
    `${ALERT_VIEW_STORAGE_KEY_PREFIX}${presetName}`,
    DEFAULT_ALERT_VIEW_CONFIG
  );

  // The stored document can be corrupt or written by another version;
  // components must never see anything but a valid config.
  const config = useMemo(
    () => parseAlertViewConfig(storedConfig),
    [storedConfig]
  );

  const setAlertView = useCallback<SetAlertView>(
    // Invalid values never reach storage: the document stays valid v1.
    (next) => setStoredConfig(parseAlertViewConfig(next)),
    [setStoredConfig]
  );

  return [config, setAlertView] as const;
}
