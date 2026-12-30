import { useRef, useState } from "react";
import { Button, Select, SelectItem, Text, TextInput } from "@tremor/react";
import {
  ArrowDownIcon,
  ArrowDownTrayIcon,
  ArrowUpIcon,
  ArrowUpTrayIcon,
  TrashIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import { v4 as uuidV4 } from "uuid";
import {
  DEFAULT_LABEL_COLOR_CONFIG,
  LabelColorConfig,
  LabelColorRule,
  LabelColorRuleMode,
  parseLabelColorConfig,
  useLabelColors,
} from "@/entities/alerts/model/useLabelColors";

// One value -> color row of the form. Stored rules keep values as a
// record, so the form rows are converted on load and on save.
interface ValueRow {
  value: string;
  color: string;
}

interface DraftRule {
  id: string;
  label: string;
  mode: LabelColorRuleMode;
  rows: ValueRow[];
  fallback: string | null;
}

// Same default as the Severity tab entries.
const NEW_ROW_COLOR = "#3b82f6";
// Shown in the color input while the fallback is unset.
const DISPLAY_FALLBACK_COLOR = "#8d8d99";
const INVALID_IMPORT_MESSAGE = "The file is not a valid label colors document.";

const emptyValueRow = (): ValueRow => ({ value: "", color: NEW_ROW_COLOR });

// jsdom has no Blob.text(), so file contents are read through FileReader.
const readFileText = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });

const emptyDraftRule = (): DraftRule => ({
  id: uuidV4(),
  label: "",
  mode: "values",
  rows: [emptyValueRow()],
  fallback: null,
});

const toDraftRules = (config: LabelColorConfig): DraftRule[] => {
  if (config.rules.length === 0) {
    // Keep one empty row so the form is ready for input.
    return [emptyDraftRule()];
  }
  const seenIds = new Set<string>();
  return config.rules.map((rule) => {
    // React keys are the rule id, so every repeat of an id already seen
    // in the document gets a fresh one.
    const id = seenIds.has(rule.id) ? uuidV4() : rule.id;
    seenIds.add(id);
    return {
      id,
      label: rule.label,
      mode: rule.mode,
      rows: Object.entries(rule.values).map(([value, color]) => ({
        value,
        color,
      })),
      fallback: rule.fallback,
    };
  });
};

/**
 * Normalizes the draft into the stored document shape: label keys and
 * values are trimmed, empty ones dropped, rules without a label dropped.
 */
export function buildLabelColorConfig(
  style: "solid" | "soft",
  rules: DraftRule[]
): LabelColorConfig {
  const builtRules: LabelColorRule[] = [];
  for (const rule of rules) {
    const label = rule.label.trim();
    if (!label) {
      continue;
    }
    const values: Record<string, string> = {};
    for (const row of rule.rows) {
      const value = row.value.trim();
      if (value) {
        values[value] = row.color;
      }
    }
    builtRules.push({
      id: rule.id,
      label,
      mode: rule.mode,
      values,
      fallback: rule.fallback,
    });
  }
  return { version: 1, style, rules: builtRules };
}

export function LabelColorsSelection({ onClose }: { onClose?: () => void }) {
  const [config, setConfig] = useLabelColors();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [style, setStyle] = useState(config.style);
  const [rules, setRules] = useState<DraftRule[]>(() => toDraftRules(config));
  const [importError, setImportError] = useState(false);

  const updateRule = (index: number, changes: Partial<DraftRule>) => {
    setRules(
      rules.map((rule, i) => (i === index ? { ...rule, ...changes } : rule))
    );
  };

  const addRule = () => {
    setRules([...rules, emptyDraftRule()]);
  };

  const removeRule = (index: number) => {
    setRules(rules.filter((_, i) => i !== index));
  };

  const moveRule = (index: number, offset: number) => {
    const target = index + offset;
    if (target < 0 || target >= rules.length) {
      return;
    }
    const updated = [...rules];
    [updated[index], updated[target]] = [updated[target], updated[index]];
    setRules(updated);
  };

  const addValueRow = (index: number) => {
    updateRule(index, { rows: [...rules[index].rows, emptyValueRow()] });
  };

  const updateValueRow = (index: number, valueIndex: number, row: ValueRow) => {
    const rows = rules[index].rows.map((current, i) =>
      i === valueIndex ? row : current
    );
    updateRule(index, { rows });
  };

  const removeValueRow = (index: number, valueIndex: number) => {
    updateRule(index, {
      rows: rules[index].rows.filter((_, i) => i !== valueIndex),
    });
  };

  const handleApply = () => {
    setConfig(buildLabelColorConfig(style, rules));
    onClose?.();
  };

  const handleReset = () => {
    setStyle(DEFAULT_LABEL_COLOR_CONFIG.style);
    setRules(toDraftRules(DEFAULT_LABEL_COLOR_CONFIG));
    setImportError(false);
  };

  const handleExport = () => {
    const exported = buildLabelColorConfig(style, rules);
    const blob = new Blob([JSON.stringify(exported, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "keep-label-colors.json";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await readFileText(file);
      const parsed = parseLabelColorConfig(JSON.parse(text));
      if (!parsed) {
        setImportError(true);
        return;
      }
      setImportError(false);
      setStyle(parsed.style);
      setRules(toDraftRules(parsed));
    } catch {
      // Not JSON, or unreadable: report and keep the draft untouched.
      setImportError(true);
    }
  };

  const handleImportInputChange = (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    // Clear the input so the same file can be chosen again.
    event.target.value = "";
    if (file) {
      handleImportFile(file);
    }
  };

  return (
    <div className="flex flex-col h-full">
      <span className="text-gray-400 text-sm mb-2">
        Color alert labels with your own rules. Settings are stored in this
        browser.
      </span>

      <div className="flex items-center gap-2 mb-3">
        <span className="text-sm text-gray-500">Badge style</span>
        <div className="inline-flex rounded-md border border-tremor-border p-0.5">
          <button
            type="button"
            data-testid="label-colors-style-solid"
            aria-pressed={style === "solid"}
            onClick={() => setStyle("solid")}
            className={`px-3 py-1 text-sm rounded-md transition duration-100 ${
              style === "solid"
                ? "bg-orange-500 text-white"
                : "text-gray-500 hover:text-tremor-content-emphasis"
            }`}
          >
            Solid
          </button>
          <button
            type="button"
            data-testid="label-colors-style-soft"
            aria-pressed={style === "soft"}
            onClick={() => setStyle("soft")}
            className={`px-3 py-1 text-sm rounded-md transition duration-100 ${
              style === "soft"
                ? "bg-orange-500 text-white"
                : "text-gray-500 hover:text-tremor-content-emphasis"
            }`}
          >
            Soft
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {rules.map((rule, index) => (
          <div
            key={rule.id}
            data-testid={`label-colors-rule-${index}`}
            className="rounded-md border border-tremor-border p-2 mb-2"
          >
            <div className="flex items-center gap-1 mb-2">
              <span className="text-sm text-gray-500">Rule {index + 1}</span>
              <div className="flex-1" />
              <button
                type="button"
                onClick={() => moveRule(index, -1)}
                disabled={index === 0}
                aria-label="Move rule up"
                data-testid={`label-colors-rule-up-${index}`}
                className="p-1 text-gray-400 hover:text-gray-600 disabled:text-gray-300 disabled:hover:text-gray-300"
              >
                <ArrowUpIcon className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => moveRule(index, 1)}
                disabled={index === rules.length - 1}
                aria-label="Move rule down"
                data-testid={`label-colors-rule-down-${index}`}
                className="p-1 text-gray-400 hover:text-gray-600 disabled:text-gray-300 disabled:hover:text-gray-300"
              >
                <ArrowDownIcon className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => removeRule(index)}
                aria-label="Remove rule"
                data-testid={`label-colors-rule-remove-${index}`}
                className="p-1 text-gray-400 hover:text-red-500"
              >
                <TrashIcon className="h-4 w-4" />
              </button>
            </div>

            {/* The panel is capped to the viewport, so this row and the
                footer wrap on narrow screens instead of overflowing. */}
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span className="text-sm text-gray-500 shrink-0">Label</span>
              <TextInput
                className="flex-1"
                placeholder="e.g. severity"
                aria-label="Label key"
                value={rule.label}
                onValueChange={(v) => updateRule(index, { label: v })}
              />
              <span className="text-sm text-gray-500 shrink-0">Mode</span>
              <Select
                className="w-44 shrink-0"
                aria-label="Color mode"
                value={rule.mode}
                onValueChange={(mode) =>
                  updateRule(index, { mode: mode as LabelColorRuleMode })
                }
              >
                <SelectItem value="values">Values</SelectItem>
                <SelectItem value="unique">Generated</SelectItem>
              </Select>
            </div>

            {rule.mode === "values" ? (
              <>
                {rule.rows.map((row, valueIndex) => (
                  <div
                    key={valueIndex}
                    className="flex items-center gap-2 mb-1"
                  >
                    <TextInput
                      className="flex-1"
                      placeholder="Value"
                      aria-label="Value"
                      value={row.value}
                      onValueChange={(v) =>
                        updateValueRow(index, valueIndex, {
                          ...row,
                          value: v,
                        })
                      }
                    />
                    <input
                      type="color"
                      aria-label="Color"
                      value={row.color}
                      onChange={(e) =>
                        updateValueRow(index, valueIndex, {
                          ...row,
                          color: e.target.value,
                        })
                      }
                      className="w-8 h-8 rounded cursor-pointer border border-gray-300 p-0.5"
                    />
                    <button
                      type="button"
                      onClick={() => removeValueRow(index, valueIndex)}
                      aria-label="Remove value"
                      className="p-1 text-gray-400 hover:text-red-500"
                    >
                      <TrashIcon className="h-4 w-4" />
                    </button>
                  </div>
                ))}
                <Button
                  variant="light"
                  color="orange"
                  size="xs"
                  className="mt-1"
                  onClick={() => addValueRow(index)}
                >
                  + Add value
                </Button>
                <div className="flex items-center gap-2 mt-2">
                  <span className="text-sm text-gray-500">
                    Default color for other values
                  </span>
                  <input
                    type="color"
                    aria-label="Default color"
                    value={rule.fallback ?? DISPLAY_FALLBACK_COLOR}
                    onChange={(e) =>
                      updateRule(index, { fallback: e.target.value })
                    }
                    className="w-8 h-8 rounded cursor-pointer border border-gray-300 p-0.5"
                  />
                  {/* The color input always shows a swatch, so the stored
                      state is spelled out next to it. */}
                  <span
                    data-testid={`label-colors-fallback-${index}`}
                    className="text-sm text-gray-400"
                  >
                    {rule.fallback ?? "Not set"}
                  </span>
                  <button
                    type="button"
                    onClick={() => updateRule(index, { fallback: null })}
                    disabled={rule.fallback === null}
                    aria-label="Clear default color"
                    className="p-1 text-gray-400 hover:text-red-500 disabled:text-gray-300 disabled:hover:text-gray-300"
                  >
                    <XMarkIcon className="h-4 w-4" />
                  </button>
                </div>
              </>
            ) : (
              <span className="text-gray-400 text-sm">
                A color is generated from a hash of the value. Different values
                can get similar colors.
              </span>
            )}
          </div>
        ))}

        <Button
          variant="light"
          color="orange"
          size="xs"
          data-testid="label-colors-add-rule"
          onClick={addRule}
        >
          + Add rule
        </Button>
      </div>

      {importError && (
        <div
          className="mt-2"
          role="alert"
          data-testid="label-colors-import-error"
        >
          <Text color="rose">{INVALID_IMPORT_MESSAGE}</Text>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="xs"
          icon={ArrowDownTrayIcon}
          data-testid="label-colors-export"
          onClick={handleExport}
        >
          Export JSON
        </Button>
        <Button
          variant="secondary"
          size="xs"
          icon={ArrowUpTrayIcon}
          data-testid="label-colors-import"
          onClick={() => fileInputRef.current?.click()}
        >
          Import JSON
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          data-testid="label-colors-import-input"
          onChange={handleImportInputChange}
        />
        <div className="flex-1" />
        <Button
          variant="secondary"
          size="xs"
          data-testid="label-colors-reset"
          onClick={handleReset}
        >
          Reset
        </Button>
        <Button
          color="orange"
          size="xs"
          data-testid="label-colors-apply"
          onClick={handleApply}
        >
          Apply
        </Button>
      </div>
    </div>
  );
}
