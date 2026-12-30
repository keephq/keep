"use client";

import { useState } from "react";
import { clsx } from "clsx";
import { isValid } from "date-fns";
import { flexRender, Row } from "@tanstack/react-table";
import { AlertDto } from "@/entities/alerts/model";
import {
  getMappedColor,
  SeverityMappingConfig,
} from "@/entities/alerts/model/useSeverityMapping";
import {
  LabelColorConfig,
  resolveLabelColor,
} from "@/entities/alerts/model/useLabelColors";
import { DynamicImageProviderIcon } from "@/components/ui";
import { LabelBadge } from "@/shared/ui/LabelBadge/LabelBadge";
import { formatDateTime } from "@/widgets/alerts-table/lib/alert-table-time-format";
import { isInteractiveClickTarget } from "@/widgets/alerts-table/lib/row-click";

// Left border colors mirror getSeverityBgClassName from the keep palette.
// The class names are written out so Tailwind sees them.
const SEVERITY_BORDER_CLASS_NAMES: Record<string, string> = {
  critical: "border-red-500",
  high: "border-orange-500",
  error: "border-orange-500",
  warning: "border-yellow-500",
  info: "border-blue-500",
};
const DEFAULT_SEVERITY_BORDER_CLASS_NAME = "border-emerald-500";

const MAX_CARD_LABELS = 6;
// The alert name is the card title, so the alertname label would repeat it.
const HIDDEN_LABEL_KEYS = ["alertname"];

interface AlertCardProps {
  row: Row<AlertDto>;
  // Both configs are read once in AlertsCardsBody and passed down, so the
  // list does not resubscribe to the same localStorage documents per card.
  severityMapping: SeverityMappingConfig;
  labelColorConfig: LabelColorConfig;
  isLastViewed?: boolean;
  onClick: (alert: AlertDto) => void;
}

// One alert as a card for the Cards view. Checkbox, status and menu are the
// cells of the table columns, so they behave exactly as in the table.
export function AlertCard({
  row,
  severityMapping,
  labelColorConfig,
  isLastViewed = false,
  onClick,
}: AlertCardProps) {
  const alert = row.original;
  const [showAllLabels, setShowAllLabels] = useState(false);
  const mappedColor = getMappedColor(alert, severityMapping);

  const renderCell = (columnId: string) => {
    const cell = row
      .getAllCells()
      .find((candidate) => candidate.column.id === columnId);
    // getAllCells ignores column visibility on purpose: the card always
    // shows the checkbox, status and menu. A missing column renders nothing.
    return cell
      ? flexRender(cell.column.columnDef.cell, cell.getContext())
      : null;
  };

  const labelEntries = Object.entries(alert.labels ?? {})
    .filter(
      ([key, value]) =>
        !HIDDEN_LABEL_KEYS.includes(key) &&
        value != null &&
        value !== "" &&
        typeof value !== "object"
    )
    .map(([key, value]) => [key, String(value)] as const);
  const shownLabels = labelEntries.slice(0, MAX_CARD_LABELS);
  const hiddenLabels = labelEntries.slice(MAX_CARD_LABELS);
  // Collapsed the card shows the first six badges; the disclosure button
  // expands the row to the full list.
  const visibleLabels = showAllLabels ? labelEntries : shownLabels;

  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (isInteractiveClickTarget(event.target)) {
      return;
    }
    onClick(alert);
  };

  // The name button is the card's keyboard access to the sidebar. A native
  // button activates on Enter and Space, but that activation does not run in
  // jsdom; preventDefault here also stops real browsers from firing a second
  // synthetic click on top of this handler.
  const handleNameKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    event.preventDefault();
    onClick(alert);
  };

  const receivedDate =
    alert.lastReceived instanceof Date
      ? alert.lastReceived
      : new Date(alert.lastReceived);
  // An invalid date must not crash the card; only a valid one gets a title.
  const receivedIso = isValid(receivedDate)
    ? receivedDate.toISOString()
    : undefined;

  return (
    <div
      data-testid="alert-card"
      className={clsx(
        "group relative w-full cursor-pointer rounded-tremor-default border-l-4 bg-tremor-background p-4 text-left ring-1 ring-tremor-ring shadow-tremor-card hover:bg-orange-100",
        SEVERITY_BORDER_CLASS_NAMES[alert.severity ?? ""] ??
          DEFAULT_SEVERITY_BORDER_CLASS_NAME,
        isLastViewed && "bg-orange-50"
      )}
      style={mappedColor ? { borderLeftColor: mappedColor } : undefined}
      onClick={handleClick}
    >
      <div className="flex items-center gap-2">
        {renderCell("checkbox")}
        {renderCell("status")}
        <button
          type="button"
          data-testid="alert-card-name"
          className="min-w-0 flex-1 truncate text-left font-semibold text-tremor-content-emphasis focus-visible:outline focus-visible:outline-2 focus-visible:outline-orange-500"
          title={alert.name}
          onClick={() => onClick(alert)}
          onKeyDown={handleNameKeyDown}
        >
          {alert.name}
        </button>
        {renderCell("alertMenu")}
      </div>
      <div className="mt-1.5 flex items-center gap-1.5 text-xs text-tremor-content-subtle">
        <span className="flex items-center gap-0.5">
          {alert.source.map((source, index) => (
            <DynamicImageProviderIcon
              key={`${source}-${index}`}
              className="inline-block size-4"
              alt={source}
              title={source}
              providerType={source}
              src={`/icons/${source}-icon.png`}
              width={16}
              height={16}
            />
          ))}
        </span>
        <span className="truncate">{alert.source.join(", ")}</span>
        <span className="ml-auto whitespace-nowrap pl-2" title={receivedIso}>
          {formatDateTime(receivedDate, "timeago")}
        </span>
      </div>
      {alert.description && (
        <p
          className="mt-2 text-sm leading-5 text-tremor-content line-clamp-2"
          title={alert.description}
        >
          {alert.description}
        </p>
      )}
      {shownLabels.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1">
          {visibleLabels.map(([key, value]) => (
            <LabelBadge
              key={key}
              name={key}
              value={value}
              color={resolveLabelColor(labelColorConfig, key, value)}
              style={labelColorConfig.style}
            />
          ))}
          {hiddenLabels.length > 0 && (
            // A title alone leaves the hidden labels out of reach for touch
            // and keyboard, so the badge is a disclosure. The card click
            // ignores buttons, so toggling it never opens the sidebar. The
            // words live in an sr-only suffix: the accessible name then
            // keeps the visible "+N" (label in name). Once everything is
            // visible the title drops with the list.
            <button
              type="button"
              data-testid="alert-card-more-labels"
              className="inline-flex items-center rounded-md bg-gray-100 px-1.5 text-xs font-medium text-gray-600"
              aria-expanded={showAllLabels}
              title={
                showAllLabels
                  ? undefined
                  : hiddenLabels
                      .map(([key, value]) => `${key}=${value}`)
                      .join(", ")
              }
              onClick={() => setShowAllLabels((current) => !current)}
            >
              {showAllLabels ? (
                "Show less"
              ) : (
                <>
                  {`+${hiddenLabels.length}`}
                  <span className="sr-only">
                    {` show ${hiddenLabels.length} more labels`}
                  </span>
                </>
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
