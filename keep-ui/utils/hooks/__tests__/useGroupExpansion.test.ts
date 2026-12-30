/**
 * Unit tests for useGroupExpansion: the mounted-group tracking, the
 * scope reset on a grouping axis or view change, and the state a group
 * keeps across unmount and remount.
 */
import { act, renderHook } from "@testing-library/react";
import { useGroupExpansion } from "@/utils/hooks/useGroupExpansion";

describe("useGroupExpansion", () => {
  it("initializes an unseen group to the default and tracks it as mounted", () => {
    const { result } = renderHook(() => useGroupExpansion(true));

    act(() => result.current.initializeGroup("severity:critical"));

    expect(result.current.isGroupExpanded("severity:critical")).toBe(true);
    expect(result.current.areAllGroupsExpanded()).toBe(true);
    // Nothing is mounted yet before the first initialization: the collapsed
    // check stays false, so a no-sections page does not offer "Expand All".
    expect(result.current.areAllGroupsCollapsed()).toBe(false);
  });

  it("resets the state when the scope changes", () => {
    const { result, rerender } = renderHook(
      ({ scope }) => useGroupExpansion(true, scope),
      { initialProps: { scope: "cards:severity" } }
    );

    act(() => {
      result.current.initializeGroup("severity:critical");
      result.current.collapseAll();
    });
    expect(result.current.isGroupExpanded("severity:critical")).toBe(false);
    expect(result.current.areAllGroupsExpanded()).toBe(false);

    // Another grouping axis mounts its own sections: they all start expanded
    // and the stale collapsed key must not leak into the new scope.
    rerender({ scope: "cards:labels.env" });

    expect(result.current.isGroupExpanded("severity:critical")).toBe(true);
    expect(result.current.areAllGroupsExpanded()).toBe(true);

    act(() => result.current.initializeGroup("labels.env:prod"));
    expect(result.current.isGroupExpanded("labels.env:prod")).toBe(true);
    expect(result.current.areAllGroupsExpanded()).toBe(true);
  });

  it("keeps the collapsed state of a removed group and restores it on re-initialize", () => {
    const { result } = renderHook(() =>
      useGroupExpansion(true, "cards:severity")
    );

    act(() => {
      result.current.initializeGroup("severity:critical");
      result.current.toggleGroup("severity:critical");
    });
    expect(result.current.isGroupExpanded("severity:critical")).toBe(false);
    expect(result.current.areAllGroupsExpanded()).toBe(false);

    // The section unmounts (filter, page change): the mounted set shrinks,
    // so the remaining (empty) set reports the all-expanded default.
    act(() => result.current.removeGroup("severity:critical"));
    expect(result.current.areAllGroupsExpanded()).toBe(true);

    // The section mounts again and is still collapsed.
    act(() => result.current.initializeGroup("severity:critical"));
    expect(result.current.isGroupExpanded("severity:critical")).toBe(false);
    expect(result.current.areAllGroupsExpanded()).toBe(false);
  });

  it("reports a mixed state as neither all expanded nor all collapsed", () => {
    const { result } = renderHook(() =>
      useGroupExpansion(true, "cards:severity")
    );

    act(() => {
      result.current.initializeGroup("severity:critical");
      result.current.initializeGroup("severity:low");
      result.current.toggleGroup("severity:critical");
    });

    expect(result.current.areAllGroupsExpanded()).toBe(false);
    expect(result.current.areAllGroupsCollapsed()).toBe(false);
  });

  it("collapses and expands only the mounted groups", () => {
    const { result } = renderHook(() =>
      useGroupExpansion(true, "cards:severity")
    );

    act(() => {
      result.current.initializeGroup("severity:critical");
      result.current.initializeGroup("severity:low");
    });
    act(() => result.current.removeGroup("severity:low"));
    act(() => result.current.collapseAll());

    // The unmounted group keeps its expanded entry, the mounted one flips.
    expect(result.current.isGroupExpanded("severity:low")).toBe(true);
    expect(result.current.isGroupExpanded("severity:critical")).toBe(false);
    expect(result.current.areAllGroupsCollapsed()).toBe(true);

    act(() => result.current.expandAll());
    expect(result.current.isGroupExpanded("severity:critical")).toBe(true);
    expect(result.current.areAllGroupsExpanded()).toBe(true);
  });

  it("keeps accumulating keys across renders without a scope", () => {
    const { result, rerender } = renderHook(
      ({ scope }) => useGroupExpansion(true, scope),
      { initialProps: { scope: null } }
    );

    act(() => result.current.initializeGroup("status:firing"));
    act(() => result.current.toggleGroup("status:firing"));
    rerender({ scope: null });

    // The unscoped hook (the Table view) keeps its state across renders.
    expect(result.current.isGroupExpanded("status:firing")).toBe(false);
    expect(result.current.areAllGroupsExpanded()).toBe(false);
  });
});
