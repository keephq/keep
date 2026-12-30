import { useState, useCallback } from "react";

export interface GroupExpansionState {
  [groupKey: string]: boolean;
}

interface ScopedExpansionState {
  // The scope key this state belongs to, or null when the hook runs unscoped.
  scope: string | null;
  expandedGroups: GroupExpansionState;
  // Keys of the groups currently mounted. The all-expanded / all-collapsed
  // checks and the bulk toggles consider only these, so a group that
  // unmounted (filter, page change, grouping axis) cannot make the state of
  // the visible groups look collapsed or expanded.
  allGroupKeys: Set<string>;
}

/**
 * Tracks which groups are expanded.
 *
 * Without a scope key the hook behaves as it always did: group keys
 * accumulate for the lifetime of the hook (the Table view relies on that).
 * With a scope key the state is scoped: a new scope (another grouping axis,
 * another view) starts from the defaults, and removeGroup() lets a group
 * unmount without losing its collapsed state within the scope.
 */
export function useGroupExpansion(
  defaultExpanded: boolean = true,
  scopeKey?: string | null
) {
  const [state, setState] = useState<ScopedExpansionState>(() => ({
    scope: scopeKey ?? null,
    expandedGroups: {},
    allGroupKeys: new Set<string>(),
  }));

  // Adjusting state when a prop changes (React docs pattern): when the scope
  // key changes, the stored state is replaced during render. Resetting here
  // instead of in an effect guarantees the stale keys cannot be observed by
  // the mount effects of the groups of the new scope.
  const scope = scopeKey ?? null;
  if (scope !== state.scope) {
    setState({
      scope: scope,
      expandedGroups: {},
      allGroupKeys: new Set<string>(),
    });
  }

  const isGroupExpanded = useCallback(
    (groupKey: string) => {
      // If the group key doesn't exist in state, use default value
      return state.expandedGroups[groupKey] ?? defaultExpanded;
    },
    [state.expandedGroups, defaultExpanded]
  );

  const toggleGroup = useCallback(
    (groupKey: string) => {
      setState((prev) => ({
        ...prev,
        expandedGroups: {
          ...prev.expandedGroups,
          [groupKey]: !(prev.expandedGroups[groupKey] ?? defaultExpanded),
        },
      }));
    },
    [defaultExpanded]
  );

  const collapseAll = useCallback(() => {
    // Only the currently mounted groups: unmounted groups keep their state.
    setState((prev) => {
      const allCollapsed: GroupExpansionState = {};
      prev.allGroupKeys.forEach((key: string) => {
        allCollapsed[key] = false;
      });
      return { ...prev, expandedGroups: allCollapsed };
    });
  }, []);

  const expandAll = useCallback(() => {
    // Only the currently mounted groups: unmounted groups keep their state.
    setState((prev) => {
      const allExpanded: GroupExpansionState = {};
      prev.allGroupKeys.forEach((key: string) => {
        allExpanded[key] = true;
      });
      return { ...prev, expandedGroups: allExpanded };
    });
  }, []);

  const setGroupExpanded = useCallback(
    (groupKey: string, expanded: boolean) => {
      setState((prev) => ({
        ...prev,
        expandedGroups: { ...prev.expandedGroups, [groupKey]: expanded },
      }));
    },
    []
  );

  // Initialize groups that haven't been seen yet. One functional update keeps
  // the identity stable: groups call this from a mount effect, and a new
  // identity on every expansion change would re-run those effects.
  const initializeGroup = useCallback(
    (groupKey: string) => {
      setState((prev) => ({
        ...prev,
        allGroupKeys: prev.allGroupKeys.has(groupKey)
          ? prev.allGroupKeys
          : new Set(prev.allGroupKeys).add(groupKey),
        expandedGroups:
          groupKey in prev.expandedGroups
            ? prev.expandedGroups
            : { ...prev.expandedGroups, [groupKey]: defaultExpanded },
      }));
    },
    [defaultExpanded]
  );

  // Stop tracking a group that unmounted. The collapsed state stays, so the
  // group is still collapsed when it is mounted again within the scope.
  const removeGroup = useCallback((groupKey: string) => {
    setState((prev) => {
      if (!prev.allGroupKeys.has(groupKey)) {
        return prev;
      }
      const nextGroupKeys = new Set(prev.allGroupKeys);
      nextGroupKeys.delete(groupKey);
      return { ...prev, allGroupKeys: nextGroupKeys };
    });
  }, []);

  // Check if all mounted groups are collapsed
  const areAllGroupsCollapsed = useCallback(() => {
    if (state.allGroupKeys.size === 0) return false;

    for (const key of state.allGroupKeys) {
      if ((state.expandedGroups[key] ?? defaultExpanded) !== false) {
        return false;
      }
    }
    return true;
  }, [state.allGroupKeys, state.expandedGroups, defaultExpanded]);

  // Check if all mounted groups are expanded
  const areAllGroupsExpanded = useCallback(() => {
    if (state.allGroupKeys.size === 0) return true;

    for (const key of state.allGroupKeys) {
      if (!(state.expandedGroups[key] ?? defaultExpanded)) {
        return false;
      }
    }
    return true;
  }, [state.allGroupKeys, state.expandedGroups, defaultExpanded]);

  // Toggle all groups based on current state
  const toggleAll = useCallback(() => {
    // If all are collapsed or mixed state, expand all
    // If all are expanded, collapse all
    if (areAllGroupsExpanded()) {
      collapseAll();
    } else {
      expandAll();
    }
  }, [areAllGroupsExpanded, collapseAll, expandAll]);

  return {
    isGroupExpanded,
    toggleGroup,
    collapseAll,
    expandAll,
    setGroupExpanded,
    initializeGroup,
    removeGroup,
    expandedGroups: state.expandedGroups,
    areAllGroupsCollapsed,
    areAllGroupsExpanded,
    toggleAll,
  };
}
