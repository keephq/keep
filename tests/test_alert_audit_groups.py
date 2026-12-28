"""
Unit tests for keep/api/models/alert_audit_groups.py - the canonical
source of the timeline group classification.

The GROUP_ACTIONS values are duplicated there as plain literals because
the file is parsed as text by the frontend contract test
(timeline-groups-contract.test.tsx). These tests pin the literals to the
ActionType enum: every listed action must be a valid ActionType, and
every alert-level ActionType must be reachable from at least one group
(INCIDENT_* actions are incidents, not alerts, and stay out of the
timeline groups).

Also covers parse_groups: None for missing/empty input, ValueError for
unknown group ids, deduplication and order preservation.
"""

import pytest

from keep.api.models.action_type import ActionType
from keep.api.models.alert_audit_groups import (
    GROUP_ACTIONS,
    TIMELINE_GROUP_IDS,
    build_groups_filter,
    parse_groups,
)


def test_group_ids_are_the_canonical_list():
    assert TIMELINE_GROUP_IDS == [
        "transitions",
        "status",
        "comments",
        "enrichment",
        "dedup",
        "service",
    ]


def test_every_group_action_is_a_valid_action_type():
    for group_id, actions in GROUP_ACTIONS.items():
        assert actions, group_id
        for action in actions:
            assert ActionType(action) is not None, (group_id, action)


def test_every_non_incident_action_type_is_covered_by_a_group():
    covered = {action for actions in GROUP_ACTIONS.values() for action in actions}
    for action_type in ActionType:
        if action_type.name.startswith("INCIDENT_"):
            continue
        assert action_type.value in covered, action_type


def test_parse_groups_missing_or_empty_is_none():
    assert parse_groups(None) is None
    assert parse_groups("") is None
    assert parse_groups(" , ") is None


def test_parse_groups_splits_strips_dedupes_and_keeps_order():
    assert parse_groups("transitions,comments") == ["transitions", "comments"]
    assert parse_groups(" transitions , transitions , comments ") == [
        "transitions",
        "comments",
    ]


def test_parse_groups_unknown_id_raises_value_error():
    with pytest.raises(ValueError) as excinfo:
        parse_groups("transitions,bogus")
    assert "bogus" in str(excinfo.value)


def test_build_groups_filter_matches_only_selected_groups(db_session):
    from keep.api.core.dependencies import SINGLE_TENANT_UUID
    from keep.api.models.db.alert import AlertAudit

    rows = [
        AlertAudit(
            tenant_id=SINGLE_TENANT_UUID,
            fingerprint="fp-groups-test",
            user_id="system",
            action=ActionType.TIGGERED.value,
            description="Alert recieved from provider with status firing",
            status="firing",
        ),
        AlertAudit(
            tenant_id=SINGLE_TENANT_UUID,
            fingerprint="fp-groups-test",
            user_id="system",
            action=ActionType.ACKNOWLEDGE.value,
            description="alert acknowledged",
        ),
        AlertAudit(
            tenant_id=SINGLE_TENANT_UUID,
            fingerprint="fp-groups-test",
            user_id="system",
            action=ActionType.GENERIC_ENRICH.value,
            description="Alert lastReceived enriched on deduplication",
            is_dedup=True,
        ),
    ]
    db_session.add_all(rows)
    db_session.commit()

    transitions_filter = build_groups_filter(["transitions"])
    dedup_filter = build_groups_filter(["dedup", "status"])
    assert transitions_filter is not None
    assert dedup_filter is not None

    matched = db_session.query(AlertAudit).filter(transitions_filter).all()
    assert [row.action for row in matched] == [ActionType.TIGGERED.value]

    matched = db_session.query(AlertAudit).filter(dedup_filter).all()
    assert {row.action for row in matched} == {
        ActionType.ACKNOWLEDGE.value,
        ActionType.GENERIC_ENRICH.value,
    }


def test_build_groups_filter_with_unknown_ids_is_none():
    # parse_groups rejects unknown ids before this point; an empty filter
    # list means "no condition" and must not match everything
    assert build_groups_filter([]) is None
