"use client";

import { Table } from "@tanstack/react-table";
import { AlertDto } from "@/entities/alerts/model";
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
  groupExpansionState?: ReturnType<typeof useGroupExpansion>;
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
  // Use the provided expansion state or create a local one
  const localGroupExpansion = useGroupExpansion(true);
  const { isGroupExpanded, toggleGroup, initializeGroup, removeGroup } =
    groupExpansionState || localGroupExpansion;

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
              isLastViewed={row.original.fingerprint === lastViewedAlert}
              onClick={onRowClick}
            />
          ))}
        </div>
      )}
    </div>
  );
}
