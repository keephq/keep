"use client";

import { useEffect, useRef } from "react";
import { Row } from "@tanstack/react-table";
import { clsx } from "clsx";
import { ChevronDownIcon } from "@heroicons/react/24/outline";
import { AlertDto } from "@/entities/alerts/model";
import {
  getMappedColor,
  getMappedColorForValue,
  SeverityMappingConfig,
} from "@/entities/alerts/model/useSeverityMapping";
import { LabelColorConfig } from "@/entities/alerts/model/useLabelColors";
import { isInteractiveClickTarget } from "@/widgets/alerts-table/lib/row-click";
import { useStickyCoverHeight } from "@/widgets/alerts-table/lib/use-sticky-cover-height";
import { AlertCard } from "@/widgets/alerts-table/ui/alert-card";

// Dot colors mirror the card border colors from the keep palette.
const SEVERITY_DOT_CLASS_NAMES: Record<string, string> = {
  critical: "bg-red-500",
  high: "bg-orange-500",
  error: "bg-orange-500",
  warning: "bg-yellow-500",
  info: "bg-blue-500",
};
const DEFAULT_SEVERITY_DOT_CLASS_NAME = "bg-emerald-500";

// Severity sections go from the most to the least urgent.
const SEVERITY_RANK: Record<string, number> = {
  critical: 0,
  high: 1,
  error: 1,
  warning: 2,
  info: 3,
  low: 4,
};
const SEVERITY_RANK_COUNT = 5;

// Values of these columns read better with a capital first letter.
const CAPITALIZED_SECTION_COLUMNS = ["status", "source"];

// Sections by the severity column or by the labels.severity label are
// severity sections: ranked, capitalized and marked with a dot.
const SEVERITY_SECTION_COLUMNS = ["severity", "labels.severity"];

const isSeveritySectionColumn = (columnId: string | null | undefined) =>
  SEVERITY_SECTION_COLUMNS.includes(columnId ?? "");

export const NO_SECTION_VALUE_TITLE = "None";

// Grid of the cards list. The minimum collapses below 320px, so a narrow
// viewport shrinks the columns instead of clipping the cards.
export const CARDS_GRID_CLASS_NAME =
  "grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(320px,100%),1fr))]";

// Keys the table model produces for "no value"; see getAlertCardSectionTitle.
const NO_VALUE_GROUP_KEYS = new Set(["", "undefined", "null"]);

export function getAlertCardSectionTitle(row: Row<AlertDto>): string {
  const columnId = row.groupingColumnId;
  // The model stringifies the grouping value into its key (arrays lose the
  // spaces, a missing value becomes "undefined"), so read the raw value of
  // the group's first alert. A display column (severity) has no value to
  // read; its key is already the plain value, so fall back to it.
  const rawValue = columnId ? row.getValue(columnId) : undefined;
  const value = rawValue !== undefined ? rawValue : row.groupingValue;
  if (
    value == null ||
    (typeof value === "string" && NO_VALUE_GROUP_KEYS.has(value))
  ) {
    return NO_SECTION_VALUE_TITLE;
  }
  // The first alert of the bucket carries the raw value; a non-array object
  // would render as "[object Object]", so name the bucket like the table
  // aggregated cell does.
  if (!Array.isArray(value) && typeof value === "object") {
    return "Multiple Objects";
  }
  const text = Array.isArray(value) ? value.join(", ") : String(value);
  const column = row.groupingColumnId ?? "";
  if (
    !isSeveritySectionColumn(column) &&
    !CAPITALIZED_SECTION_COLUMNS.includes(column)
  ) {
    return text;
  }
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// The table groups come in first-occurrence order; sections are ordered so
// that the most urgent severity is first and everything else is alphabetical.
export function sortAlertCardSections(rows: Row<AlertDto>[]): Row<AlertDto>[] {
  const bySeverity =
    rows.length > 0 && isSeveritySectionColumn(rows[0].groupingColumnId);
  return [...rows].sort((a, b) => {
    if (bySeverity) {
      const rankA =
        SEVERITY_RANK[String(a.groupingValue)] ?? SEVERITY_RANK_COUNT;
      const rankB =
        SEVERITY_RANK[String(b.groupingValue)] ?? SEVERITY_RANK_COUNT;
      if (rankA !== rankB) {
        return rankA - rankB;
      }
    }
    return getAlertCardSectionTitle(a).localeCompare(
      getAlertCardSectionTitle(b),
      undefined,
      { sensitivity: "base" }
    );
  });
}

interface AlertCardSectionProps {
  row: Row<AlertDto>; // the grouped row
  // Both configs are read once in AlertsCardsBody: the section paints its
  // dot with the mapping and hands both down to its cards.
  severityMapping: SeverityMappingConfig;
  labelColorConfig: LabelColorConfig;
  isExpanded: boolean;
  lastViewedAlert: string | null;
  onToggle: () => void;
  onInitialized: (sectionKey: string) => void;
  onRemoved?: (sectionKey: string) => void;
  onRowClick: (alert: AlertDto) => void;
}

// One section of the Cards view: a header that collapses and expands the
// cards of one group. The whole header is the toggle, like a table group row.
export function AlertCardSection({
  row,
  severityMapping,
  labelColorConfig,
  isExpanded,
  lastViewedAlert,
  onToggle,
  onInitialized,
  onRemoved,
  onRowClick,
}: AlertCardSectionProps) {
  const sectionKey = row.id;
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const coverHeight = useStickyCoverHeight(sentinelRef);
  const isSeveritySection = isSeveritySectionColumn(row.groupingColumnId);
  // The mapping paints the dot by the section's own value: a labels.severity
  // section follows the label value, not the alert's own severity field (the
  // two can differ).
  const mappedColor = isSeveritySection
    ? row.groupingColumnId === "labels.severity"
      ? getMappedColorForValue(row.getValue("labels.severity"), severityMapping)
      : getMappedColor(row.original, severityMapping)
    : null;

  // Track the section so Collapse All / Expand All knows about it. The key is
  // dropped on unmount so the button state follows only the sections that are
  // currently visible; the collapsed entry itself stays, so a section that
  // comes back (filter, page change) is still collapsed.
  useEffect(() => {
    onInitialized(sectionKey);
    return () => onRemoved?.(sectionKey);
  }, [sectionKey, onInitialized, onRemoved]);

  const title = getAlertCardSectionTitle(row);
  const alertCount = row.subRows.length;

  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (isInteractiveClickTarget(event.target, event.currentTarget)) {
      return;
    }
    onToggle();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    event.preventDefault();
    onToggle();
  };

  return (
    <section>
      <div ref={sentinelRef} aria-hidden="true" className="h-0" />
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isExpanded}
        title={isExpanded ? "Collapse section" : "Expand section"}
        data-testid="alert-card-section"
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        // -mx-3 spans the full inner width: the cards wrapper pads the list by p-3.
        className="-mx-3 sticky top-0 z-10 flex cursor-pointer select-none items-center gap-2 rounded-tremor-default bg-gray-50 px-2 py-1.5 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-orange-500"
      >
        {coverHeight > 0 && (
          <div
            aria-hidden="true"
            data-testid="alert-card-section-cover"
            className="absolute inset-x-0 bottom-full bg-white"
            style={{ height: coverHeight }}
          />
        )}
        <ChevronDownIcon
          className={clsx(
            "h-4 w-4 text-gray-500 transition-transform",
            !isExpanded && "-rotate-90"
          )}
        />
        {isSeveritySection && (
          <span
            data-testid="alert-card-section-dot"
            className={clsx(
              "inline-block size-2.5 rounded-full",
              SEVERITY_DOT_CLASS_NAMES[String(row.groupingValue)] ??
                DEFAULT_SEVERITY_DOT_CLASS_NAME
            )}
            style={mappedColor ? { backgroundColor: mappedColor } : undefined}
          />
        )}
        <span className="font-semibold text-tremor-content-emphasis">
          {title}
        </span>
        <span
          className="text-xs text-tremor-content-subtle"
          data-testid="alert-card-section-count"
        >
          {alertCount} {alertCount === 1 ? "alert" : "alerts"}
        </span>
      </div>
      {isExpanded && (
        <div className={clsx("mb-5", CARDS_GRID_CLASS_NAME)}>
          {row.subRows.map((subRow, index) => (
            <AlertCard
              key={`${subRow.id}-${index}`}
              row={subRow}
              severityMapping={severityMapping}
              labelColorConfig={labelColorConfig}
              isLastViewed={subRow.original.fingerprint === lastViewedAlert}
              onClick={onRowClick}
            />
          ))}
        </div>
      )}
    </section>
  );
}
