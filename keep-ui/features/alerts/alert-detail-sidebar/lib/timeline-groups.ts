// Grouping of alert audit events for the timeline filter. The backend owns
// the classification: the sidebar sends the enabled group ids via the
// `groups` query parameter and renders whatever the response contains
// (see keep/api/models/alert_audit_groups.py for the canonical rules).

export type TimelineGroupId =
  | "transitions"
  | "status"
  | "comments"
  | "enrichment"
  | "dedup"
  | "service";

export type TimelineGroup = {
  id: TimelineGroupId;
  label: string;
};

export type EnabledGroups = Record<string, boolean>;

export const GROUPS: TimelineGroup[] = [
  { id: "transitions", label: "Firing and resolved" },
  { id: "status", label: "Other status changes" },
  { id: "comments", label: "Comments" },
  { id: "enrichment", label: "Enrichment" },
  { id: "dedup", label: "Deduplication" },
  { id: "service", label: "Service events" },
];

export const DEFAULT_ENABLED_GROUPS: EnabledGroups = {
  transitions: true,
  status: false,
  comments: false,
  enrichment: false,
  dedup: false,
  service: false,
};

// The audit endpoint window size requested by the sidebar. When exactly
// this many events come back, older matching events may exist but are not
// part of the response.
export const TIMELINE_LIMIT = 500;

export const enabledGroupIds = (enabledGroups: EnabledGroups): string[] =>
  GROUPS.map((group) => group.id).filter((id) => enabledGroups[id]);

export const areAllGroupsEnabled = (enabledGroups: EnabledGroups): boolean =>
  GROUPS.every((group) => enabledGroups[group.id]);
