"""
Canonical definition of the alert timeline groups, shared by the audit
API and the tests. The UI renders the same group ids and labels, but the
classification itself lives here (server-side): the frontend sends the
enabled group ids and the backend filters in SQL before applying LIMIT.

The group predicates split actions that belong to several groups:

- TIGGERED / MANUAL_STATUS_CHANGE / API_STATUS_CHANGE are transitions when
  the row's status is firing or resolved, other status changes otherwise;
- "alert enriched" rows are deduplication events when is_dedup is TRUE and
  enrichment events otherwise (NULL counts as enrichment, so rows written
  before the column existed keep landing in enrichment).

Everything here is duplicated as plain literals on purpose: the file is
parsed as text by a frontend contract test, and the backend tests pin
the literals to the ActionType enum.
"""

from typing import Optional

import sqlalchemy as sa

from keep.api.models.db.alert import AlertAudit

TIMELINE_GROUP_IDS: list[str] = [
    "transitions",
    "status",
    "comments",
    "enrichment",
    "dedup",
    "service",
]

# All action values each group can return. Conditional members (rows that
# this group returns only when status / is_dedup says so) are listed here
# too, so the contract between the UI and the backend stays explicit.
GROUP_ACTIONS: dict[str, tuple[str, ...]] = {
    "transitions": (
        "alert was triggered",
        "alert status manually changed",
        "alert status changed by API",
        "alert automatically resolved",
        "alert automatically resolved by API",
        "alert manually resolved",
    ),
    "status": (
        "alert was triggered",
        "alert status manually changed",
        "alert status changed by API",
        "alert acknowledged",
        "alert status undone",
    ),
    "comments": (
        "a comment was added to the alert",
        "a comment was removed from the alert",
    ),
    "enrichment": (
        "alert enriched",
        "alert un-enriched",
        "alert enriched by workflow",
        "alert enriched by mapping rule",
        "alert enriched by extraction rule",
        "alert enrichments disposed",
    ),
    "dedup": (
        "alert was deduplicated",
        "alert enriched",
    ),
    "service": (
        "alert was assigned with ticket",
        "alert was unassigned from ticket",
        "alert ticket was updated",
        "alert deleted",
        "Alert is in maintenance window",
        "Alert has been removed from maintenance window",
        "Alert dismissal expired",
    ),
}

# Actions whose row lands in transitions when the status column is firing
# or resolved, and in the status group otherwise.
_SHARED_STATUS_ACTIONS = (
    "alert was triggered",
    "alert status manually changed",
    "alert status changed by API",
)

# Actions that always mean a firing <-> resolved transition.
_RESOLVE_ACTIONS = (
    "alert automatically resolved",
    "alert automatically resolved by API",
    "alert manually resolved",
)

# Enrichment actions other than the generic "alert enriched" row, which is
# split between enrichment and dedup by the is_dedup column.
_PLAIN_ENRICH_ACTIONS = (
    "alert un-enriched",
    "alert enriched by workflow",
    "alert enriched by mapping rule",
    "alert enriched by extraction rule",
    "alert enrichments disposed",
)


def parse_groups(raw: Optional[str]) -> Optional[list[str]]:
    """Parse the comma-separated `groups` query parameter.

    Returns None when the parameter is missing, empty or strips down to
    nothing (same behavior as no parameter). Raises ValueError for group
    ids that are not in TIMELINE_GROUP_IDS.
    """
    if not raw:
        return None
    group_ids = []
    for part in raw.split(","):
        group_id = part.strip()
        if not group_id:
            continue
        if group_id not in TIMELINE_GROUP_IDS:
            raise ValueError(f"Unknown timeline group: {group_id}")
        if group_id not in group_ids:
            group_ids.append(group_id)
    return group_ids or None


def build_groups_filter(group_ids: list[str]):
    """SQLAlchemy condition matching every row that belongs to one of the
    given groups, for select(...).where(...). Predicates are NULL-safe on
    the status and is_dedup columns: rows written before those columns
    existed are classified by their action alone.
    """
    conditions = []
    for group_id in group_ids:
        condition = _group_predicates().get(group_id)
        if condition is not None:
            conditions.append(condition)
    if not conditions:
        return None
    return sa.or_(*conditions)


def _group_predicates() -> dict:
    action = AlertAudit.action
    status = AlertAudit.status
    is_dedup = AlertAudit.is_dedup
    return {
        # resolve actions are always transitions; the shared status actions
        # only when the row carries a firing or resolved status
        "transitions": sa.or_(
            action.in_(_RESOLVE_ACTIONS),
            sa.and_(
                action.in_(_SHARED_STATUS_ACTIONS),
                status.in_(["firing", "resolved"]),
            ),
        ),
        # the other side of the split: shared status actions with a status
        # that is neither firing nor resolved (or no status at all), plus
        # acknowledge and status undone
        "status": sa.or_(
            sa.and_(
                action.in_(_SHARED_STATUS_ACTIONS),
                sa.or_(status.is_(None), status.not_in(["firing", "resolved"])),
            ),
            action.in_(["alert acknowledged", "alert status undone"]),
        ),
        "comments": action.in_(GROUP_ACTIONS["comments"]),
        # "alert enriched" rows are enrichment when is_dedup is not TRUE
        # (NULL included, so legacy rows stay in enrichment)
        "enrichment": sa.or_(
            action.in_(_PLAIN_ENRICH_ACTIONS),
            sa.and_(action == "alert enriched", is_dedup.is_not(True)),
        ),
        "dedup": sa.or_(
            action == "alert was deduplicated",
            sa.and_(action == "alert enriched", is_dedup.is_(True)),
        ),
        "service": action.in_(GROUP_ACTIONS["service"]),
    }
