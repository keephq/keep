import { resolveTableGrouping } from "../alert-view-grouping";
import { AlertViewConfig } from "@/entities/alerts/model/useAlertView";

const tableConfig = (
  overrides: Partial<AlertViewConfig> = {}
): AlertViewConfig => ({
  version: 1,
  view: "table",
  sectionBy: null,
  ...overrides,
});

describe("resolveTableGrouping", () => {
  it("returns the table grouping by reference in the table view", () => {
    const tableGrouping = ["status"];
    const result = resolveTableGrouping(tableConfig(), tableGrouping, true);
    expect(result).toBe(tableGrouping);
  });

  it("returns one stable empty array in the cards view without sectionBy", () => {
    const config = tableConfig({ view: "cards" });
    expect(resolveTableGrouping(config, ["status"], true)).toEqual([]);
    const first = resolveTableGrouping(config, ["status"], true);
    const second = resolveTableGrouping(config, ["status"], true);
    expect(first).toBe(second);
    expect(first).toHaveLength(0);
  });

  it("returns [sectionBy] in the cards view when the column exists", () => {
    const config = tableConfig({ view: "cards", sectionBy: "labels.team" });
    expect(resolveTableGrouping(config, [], true)).toEqual(["labels.team"]);
  });

  it("returns an empty array in the cards view when the column is gone", () => {
    const config = tableConfig({ view: "cards", sectionBy: "labels.gone" });
    expect(resolveTableGrouping(config, ["status"], false)).toEqual([]);
  });

  it("does not mutate its inputs", () => {
    const config = tableConfig({ view: "cards", sectionBy: "status" });
    const tableGrouping = ["source"];
    resolveTableGrouping(config, tableGrouping, true);
    expect(tableGrouping).toEqual(["source"]);
    expect(config.sectionBy).toBe("status");
  });
});
