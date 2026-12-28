import {
  areAllGroupsEnabled,
  DEFAULT_ENABLED_GROUPS,
  enabledGroupIds,
  GROUPS,
  TIMELINE_LIMIT,
} from "../timeline-groups";

describe("timeline groups", () => {
  it("keeps the canonical group order and labels", () => {
    expect(GROUPS.map((group) => group.id)).toEqual([
      "transitions",
      "status",
      "comments",
      "enrichment",
      "dedup",
      "service",
    ]);
    expect(GROUPS.map((group) => group.label)).toEqual([
      "Firing and resolved",
      "Other status changes",
      "Comments",
      "Enrichment",
      "Deduplication",
      "Service events",
    ]);
  });

  it("enables only transitions by default", () => {
    expect(enabledGroupIds(DEFAULT_ENABLED_GROUPS)).toEqual(["transitions"]);
    expect(areAllGroupsEnabled(DEFAULT_ENABLED_GROUPS)).toBe(false);
  });

  it("returns the enabled group ids in the canonical order", () => {
    expect(enabledGroupIds({ dedup: true, transitions: true })).toEqual([
      "transitions",
      "dedup",
    ]);
    expect(enabledGroupIds({})).toEqual([]);
    expect(enabledGroupIds({ transitions: false })).toEqual([]);
  });

  it("detects when every group is enabled", () => {
    const allGroups = Object.fromEntries(
      GROUPS.map((group) => [group.id, true])
    );
    expect(areAllGroupsEnabled(allGroups)).toBe(true);
    expect(areAllGroupsEnabled({ ...allGroups, service: false })).toBe(false);
  });

  it("pins the timeline window limit to 500", () => {
    expect(TIMELINE_LIMIT).toBe(500);
  });
});
