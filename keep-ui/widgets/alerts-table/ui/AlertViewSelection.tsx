"use client";

import { Button } from "@tremor/react";
import { Squares2X2Icon, TableCellsIcon } from "@heroicons/react/24/outline";
import { AlertView } from "@/entities/alerts/model/useAlertView";

interface AlertViewSelectionProps {
  view: AlertView;
  onChange: (view: AlertView) => void;
}

// Switch between the table and the cards view of the alerts feed. The state
// lives in the caller.
export function AlertViewSelection({
  view,
  onChange,
}: AlertViewSelectionProps) {
  return (
    <div
      className="flex items-center gap-1"
      role="group"
      aria-label="Alert view"
      data-testid="alert-view-selection"
    >
      <Button
        type="button"
        variant="light"
        color={view === "table" ? "orange" : "gray"}
        icon={TableCellsIcon}
        tooltip="Table"
        aria-label="Table"
        aria-pressed={view === "table"}
        data-testid="alert-view-table"
        onClick={() => onChange("table")}
      />
      <Button
        type="button"
        variant="light"
        color={view === "cards" ? "orange" : "gray"}
        icon={Squares2X2Icon}
        tooltip="Cards"
        aria-label="Cards"
        aria-pressed={view === "cards"}
        data-testid="alert-view-cards"
        onClick={() => onChange("cards")}
      />
    </div>
  );
}
