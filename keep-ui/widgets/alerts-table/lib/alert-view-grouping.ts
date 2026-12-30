import { GroupingState } from "@tanstack/react-table";
import { AlertViewConfig } from "@/entities/alerts/model/useAlertView";

// Shared so the table model sees the same empty grouping on every render.
const NO_GROUPING: GroupingState = [];

/**
 * Grouping the table model runs with. The table view keeps its own grouping
 * state, set from the header menus. The cards view is split into sections by
 * the configured column, as long as the table has that column: label columns
 * come and go with the loaded alerts.
 */
export function resolveTableGrouping(
  alertView: Pick<AlertViewConfig, "view" | "sectionBy">,
  tableGrouping: GroupingState,
  hasSectionColumn: boolean
): GroupingState {
  if (alertView.view !== "cards") {
    return tableGrouping;
  }
  const { sectionBy } = alertView;
  if (sectionBy === null || !hasSectionColumn) {
    return NO_GROUPING;
  }
  return [sectionBy];
}
