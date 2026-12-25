"use client";

import { Table } from "@tanstack/react-table";
import { AlertDto } from "@/entities/alerts/model";
import {
  SeverityMappingConfig,
  useSeverityMapping,
} from "@/entities/alerts/model/useSeverityMapping";
import {
  LabelColorConfig,
  useLabelColors,
} from "@/entities/alerts/model/useLabelColors";
import { useGroupExpansion } from "@/utils/hooks/useGroupExpansion";
import { AlertCard } from "@/widgets/alerts-table/ui/alert-card";
import {
  AlertCardSection,
  sortAlertCardSections,
} from "@/widgets/alerts-table/ui/alert-card-section";

const CARDS_GRID_CLASS_NAME =
  "grid gap-4 grid-cols-[repeat(auto-fill,minmax(320px,1fr))]";

interface AlertsCardsBodyProps {
  table: Table<AlertDto>;
  showSkeleton: boolean;
  pageSize?: number;
  lastViewedAlert: string | null;
  onRowClick: (alert: AlertDto) => void;
  groupExpansionState: ReturnType<typeof useGroupExpansion>;
}

// Body of the Cards view: rows of the same table instance as cards, grouped
// rows as collapsible sections.
export function AlertsCardsBody({
  table,
  showSkeleton,
  pageSize,
  lastViewedAlert,
  onRowClick,
  groupExpansionState,
}: AlertsCardsBodyProps) {
  // Both color configs are read once for the whole list: a hook per card
  // would resubscribe to the same localStorage documents for every row.
  const { severityMapping } = useSeverityMapping();
  const [labelColorConfig] = useLabelColors();
  const { isGroupExpanded, toggleGroup, initializeGroup, removeGroup } =
    groupExpansionState;

  if (showSkeleton) {
    return (
      <div
        data-testid="alerts-cards-skeleton"
        className={CARDS_GRID_CLASS_NAME}
      >
        {Array.from({ length: pageSize || 20 }).map((_, index) => (
          <div
            key={index}
            className="h-28 rounded-tremor-default bg-gray-200 animate-pulse"
          />
        ))}
      </div>
    );
  }

  // Same trick as the table body: the API may return duplicated ids
  const visitedIds = new Set<string>();
  const renderingKeyFor = (id: string, index: number) => {
    if (visitedIds.has(id)) {
      return `${id}-${index}`;
    }
    visitedIds.add(id);
    return id;
  };

  const rows = table.getRowModel().rows;
  const sections = sortAlertCardSections(
    rows.filter((row) => row.getIsGrouped())
  );
  const ungroupedRows = rows.filter((row) => !row.getIsGrouped());

  return (
    <div data-testid="alerts-cards" className="flex flex-col">
      {sections.map((row, index) => (
        <AlertCardSection
          key={renderingKeyFor(row.id, index)}
          row={row}
          severityMapping={severityMapping}
          labelColorConfig={labelColorConfig}
          isExpanded={isGroupExpanded(row.id)}
          lastViewedAlert={lastViewedAlert}
          onToggle={() => toggleGroup(row.id)}
          onInitialized={initializeGroup}
          onRemoved={removeGroup}
          onRowClick={onRowClick}
        />
      ))}
      {ungroupedRows.length > 0 && (
        <div className={CARDS_GRID_CLASS_NAME}>
          {ungroupedRows.map((row, index) => (
            <AlertCard
              key={renderingKeyFor(row.id, index)}
              row={row}
              severityMapping={severityMapping}
              labelColorConfig={labelColorConfig}
              isLastViewed={row.original.fingerprint === lastViewedAlert}
              onClick={onRowClick}
            />
          ))}
        </div>
      )}
    </div>
  );
}
