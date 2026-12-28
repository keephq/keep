"""
Write-path tests for the AlertAudit status / is_dedup columns.

Every audit write path fills the two columns by rule:

- status-bearing paths write the alert status after the event, validated
  against AlertStatus (invalid values become NULL);
- the deduplication path marks its "alert enriched" row with
  is_dedup = True; other "alert enriched" rows written by the enrichment
  paths (_enrich_entity and batch_enrich) get False;
- every other path leaves both columns NULL.

Covers the write sites: process_event (TIGGERED /
AUTOMATIC_RESOLVE / DEDUPLICATED + the dedup enrichment row), _enrich_entity
(status changes through /alerts/enrich by user and by API key, generic
enrichment), batch_enrich (same classification rules as _enrich_entity, both
its insert and update branches), the note enrichment (COMMENT) and the
assign route (ACKNOWLEDGE). Modeled on tests/test_alert_audit.py: NO_AUTH single
tenant app, in-memory sqlite via the db_session fixture, fingerprints unique
per test.
"""

import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from keep.api.bl.enrichments_bl import EnrichmentsBl
from keep.api.core import db as core_db
from keep.api.core.dependencies import SINGLE_TENANT_UUID
from keep.api.models.action_type import ActionType
from keep.api.models.alert import AlertStatus
from keep.api.models.alert_audit_groups import build_groups_filter
from keep.api.models.db.alert import AlertAudit, AlertDeduplicationRule, AlertEnrichment
from keep.identitymanager.authenticatedentity import AuthenticatedEntity
from tests.fixtures.client import client, setup_api_key, test_app  # noqa: F401

AUTH = {"x-api-key": "some-key"}  # api key name set -> *_BY_API audit actions

TRIGGERED = ActionType.TIGGERED.value
MANUAL_RESOLVE = ActionType.MANUAL_RESOLVE.value
MANUAL_STATUS_CHANGE = ActionType.MANUAL_STATUS_CHANGE.value
API_STATUS_CHANGE = ActionType.API_STATUS_CHANGE.value
API_AUTOMATIC_RESOLVE = ActionType.API_AUTOMATIC_RESOLVE.value
AUTOMATIC_RESOLVE = ActionType.AUTOMATIC_RESOLVE.value
DEDUPLICATED = ActionType.DEDUPLICATED.value
GENERIC_ENRICH = ActionType.GENERIC_ENRICH.value
ACKNOWLEDGE = ActionType.ACKNOWLEDGE.value
COMMENT = ActionType.COMMENT.value

DEDUP_DESCRIPTION = "Alert lastReceived enriched on deduplication"


def _fingerprint(prefix="fp-audit-write"):
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def _admin_bearer(email="admin@keephq"):
    """NO_AUTH bearer token: no api key name -> MANUAL_* audit actions."""
    payload = json.dumps({"tenant_id": SINGLE_TENANT_UUID, "user_id": email})
    return {"Authorization": f"Bearer {payload}"}


def _audit_rows(db_session, fingerprint):
    return (
        db_session.query(AlertAudit)
        .filter(AlertAudit.fingerprint == fingerprint)
        .order_by(AlertAudit.timestamp)
        .all()
    )


def _rows_by_action(db_session, fingerprint):
    rows = {}
    for row in _audit_rows(db_session, fingerprint):
        rows.setdefault(row.action, []).append(row)
    return rows


def _enrich(client, fingerprint, enrichments, headers):
    return client.post(
        "/alerts/enrich",
        headers=headers,
        json={"enrichments": enrichments, "fingerprint": fingerprint},
    )


def _seed_existing_enrichment(db_session, fingerprint):
    """Create the AlertEnrichment row for the update branch of db.batch_enrich
    (the branch taken when the fingerprint already has an enrichment)."""
    db_session.add(
        AlertEnrichment(
            tenant_id=SINGLE_TENANT_UUID,
            alert_fingerprint=fingerprint,
            enrichments={"environment": "prod"},
        )
    )
    db_session.commit()


def _batch_enrich(db_session, fingerprint, enrichments, action_type):
    """Drive db.batch_enrich directly, the write site under test, with the
    metadata the routes compute for these enrichments."""
    core_db.batch_enrich(
        SINGLE_TENANT_UUID,
        [fingerprint],
        enrichments,
        action_type,
        "admin@keephq",
        f"batch enrich {action_type.value}",
    )


def _batch_audit_row(db_session, fingerprint):
    rows = _audit_rows(db_session, fingerprint)
    assert len(rows) == 1
    return rows[0]


def _rows_in_groups(db_session, fingerprint, group_ids):
    """The audit query the timeline runs for the given groups (same
    classification the group tests pin): build_groups_filter in SQL."""
    return (
        db_session.query(AlertAudit)
        .filter(AlertAudit.fingerprint == fingerprint)
        .filter(build_groups_filter(group_ids))
        .all()
    )


# Both code branches of db.batch_enrich: fingerprint without an existing
# enrichment row (insert) and with one (merge/update).
ENRICHMENT_BRANCHES = [False, True]


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_process_event_writes_status_for_triggered_and_resolved(
    db_session, client, test_app, create_alert
):
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))
    create_alert(fp, AlertStatus.RESOLVED, datetime.now(timezone.utc))

    rows = _rows_by_action(db_session, fp)

    assert [row.status for row in rows[TRIGGERED]] == ["firing"]
    assert [row.status for row in rows[AUTOMATIC_RESOLVE]] == ["resolved"]
    # these audit rows are not enrichment rows: is_dedup stays NULL
    assert all(
        row.is_dedup is None
        for action in (TRIGGERED, AUTOMATIC_RESOLVE)
        for row in rows[action]
    )


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_deduplication_marks_its_enrichment_row(
    db_session, client, test_app, create_alert
):
    """The deduplication path writes a DEDUPLICATED row without status and
    an "alert enriched" row with is_dedup = True."""
    fp = _fingerprint()
    db_session.add(
        AlertDeduplicationRule(
            name="test-full-dedup",
            fingerprint_fields=["service"],
            full_deduplication=True,
            ignore_fields=["fingerprint", "lastReceived", "id"],
            is_provisioned=True,
            tenant_id=SINGLE_TENANT_UUID,
            description="test",
            provider_id="test",
            provider_type="keep",
            last_updated_by="test",
            created_by="test",
        )
    )
    db_session.commit()

    now = datetime.now(timezone.utc)
    create_alert(fp, AlertStatus.FIRING, now, details={"service": "svc"})
    create_alert(
        fp, AlertStatus.FIRING, now + timedelta(hours=1), details={"service": "svc"}
    )

    rows = _rows_by_action(db_session, fp)

    assert len(rows[DEDUPLICATED]) == 1
    assert rows[DEDUPLICATED][0].status is None
    assert rows[DEDUPLICATED][0].is_dedup is None

    dedup_enrichment_rows = [
        row for row in rows[GENERIC_ENRICH] if row.description == DEDUP_DESCRIPTION
    ]
    assert len(dedup_enrichment_rows) == 1
    assert dedup_enrichment_rows[0].is_dedup is True
    assert dedup_enrichment_rows[0].status is None


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_manual_status_change_writes_status(db_session, client, test_app, create_alert):
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))
    assert (
        _enrich(client, fp, {"status": "acknowledged"}, _admin_bearer()).status_code
        == 200
    )
    assert (
        _enrich(client, fp, {"status": "resolved"}, _admin_bearer()).status_code == 200
    )

    rows = _rows_by_action(db_session, fp)

    assert rows[MANUAL_STATUS_CHANGE][0].status == "acknowledged"
    assert rows[MANUAL_RESOLVE][0].status == "resolved"
    assert all(
        row.is_dedup is None
        for action in (MANUAL_STATUS_CHANGE, MANUAL_RESOLVE)
        for row in rows[action]
    )


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_api_status_change_writes_status(db_session, client, test_app, create_alert):
    """Status changes by API key. NO_AUTH HTTP requests never carry an api
    key name (NoAuthVerifier returns an identity without one), so this
    drives the exact write path the /alerts/enrich route uses
    (EnrichmentsBl.get_enrichment_metadata + enrich_entity) with a
    synthetic API-key identity."""
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))

    entity = AuthenticatedEntity(
        tenant_id=SINGLE_TENANT_UUID, email="api@keephq", api_key_name="my-key"
    )
    enrichments_bl = EnrichmentsBl(SINGLE_TENANT_UUID, db=db_session)
    for status in ("suppressed", "resolved"):
        action_type, action_description, _, _ = enrichments_bl.get_enrichment_metadata(
            {"status": status}, entity
        )
        enrichments_bl.enrich_entity(
            fingerprint=fp,
            enrichments={"status": status},
            action_type=action_type,
            action_callee=entity.email,
            action_description=action_description,
        )

    rows = _rows_by_action(db_session, fp)

    assert rows[API_STATUS_CHANGE][0].status == "suppressed"
    assert rows[API_AUTOMATIC_RESOLVE][0].status == "resolved"
    assert all(
        row.is_dedup is None
        for action in (API_STATUS_CHANGE, API_AUTOMATIC_RESOLVE)
        for row in rows[action]
    )


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_invalid_status_value_writes_null(db_session, client, test_app, create_alert):
    """The enrichment API accepts arbitrary status strings; the audit row
    must keep the column NULL instead of storing an unknown value."""
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))
    assert _enrich(client, fp, {"status": "bogus"}, _admin_bearer()).status_code == 200

    rows = _rows_by_action(db_session, fp)

    assert rows[MANUAL_STATUS_CHANGE][0].status is None


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_generic_enrichment_row_is_marked_not_dedup(
    db_session, client, test_app, create_alert
):
    """Ordinary "alert enriched" rows (not from deduplication) carry
    is_dedup = False and no status."""
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))
    assert (
        _enrich(client, fp, {"environment": "prod"}, _admin_bearer()).status_code == 200
    )

    rows = _rows_by_action(db_session, fp)

    assert len(rows[GENERIC_ENRICH]) == 1
    assert rows[GENERIC_ENRICH][0].is_dedup is False
    assert rows[GENERIC_ENRICH][0].status is None


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_comment_row_leaves_columns_null(db_session, client, test_app, create_alert):
    """The note enrichment writes a COMMENT audit row: no status and no dedup
    marker."""
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))
    assert (
        client.post(
            "/alerts/enrich/note",
            headers=AUTH,
            json={"note": "looking", "fingerprint": fp},
        ).status_code
        == 200
    )

    rows = _rows_by_action(db_session, fp)

    assert rows[COMMENT][0].status is None
    assert rows[COMMENT][0].is_dedup is None


# batch_enrich writes the same classifying columns as _enrich_entity. Every
# scenario runs against both of its code branches (new and existing
# enrichment row). Fingerprints are unique per test, like everywhere else in
# this module.


@pytest.mark.parametrize("with_existing_enrichment", ENRICHMENT_BRANCHES)
@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_batch_manual_status_change_to_firing_is_a_transition(
    db_session, test_app, with_existing_enrichment
):
    """The keep-ui "Change status" modal fires POST /alerts/batch_enrich with
    status=firing; the audit row must carry the status so the transitions
    group matches it in SQL (and the status group must not)."""
    fp = _fingerprint()
    if with_existing_enrichment:
        _seed_existing_enrichment(db_session, fp)
    _batch_enrich(db_session, fp, {"status": "firing"}, ActionType.MANUAL_STATUS_CHANGE)

    row = _batch_audit_row(db_session, fp)
    assert row.status == "firing"
    assert row.is_dedup is None

    assert [r.id for r in _rows_in_groups(db_session, fp, ["transitions"])] == [row.id]
    assert _rows_in_groups(db_session, fp, ["status"]) == []


@pytest.mark.parametrize("with_existing_enrichment", ENRICHMENT_BRANCHES)
@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_batch_api_status_change_to_firing_is_a_transition(
    db_session, test_app, with_existing_enrichment
):
    """Same classification for batch status changes by API key."""
    fp = _fingerprint()
    if with_existing_enrichment:
        _seed_existing_enrichment(db_session, fp)
    _batch_enrich(db_session, fp, {"status": "firing"}, ActionType.API_STATUS_CHANGE)

    row = _batch_audit_row(db_session, fp)
    assert row.status == "firing"
    assert row.is_dedup is None

    assert [r.id for r in _rows_in_groups(db_session, fp, ["transitions"])] == [row.id]
    assert _rows_in_groups(db_session, fp, ["status"]) == []


@pytest.mark.parametrize("with_existing_enrichment", ENRICHMENT_BRANCHES)
@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_batch_status_change_to_acknowledged_lands_in_status_group(
    db_session, test_app, with_existing_enrichment
):
    fp = _fingerprint()
    if with_existing_enrichment:
        _seed_existing_enrichment(db_session, fp)
    _batch_enrich(
        db_session, fp, {"status": "acknowledged"}, ActionType.MANUAL_STATUS_CHANGE
    )

    row = _batch_audit_row(db_session, fp)
    assert row.status == "acknowledged"
    assert row.is_dedup is None

    assert [r.id for r in _rows_in_groups(db_session, fp, ["status"])] == [row.id]
    assert _rows_in_groups(db_session, fp, ["transitions"]) == []


@pytest.mark.parametrize("with_existing_enrichment", ENRICHMENT_BRANCHES)
@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_batch_manual_resolve_is_a_transition(
    db_session, test_app, with_existing_enrichment
):
    fp = _fingerprint()
    if with_existing_enrichment:
        _seed_existing_enrichment(db_session, fp)
    _batch_enrich(db_session, fp, {"status": "resolved"}, ActionType.MANUAL_RESOLVE)

    row = _batch_audit_row(db_session, fp)
    assert row.status == "resolved"
    assert row.is_dedup is None

    assert [r.id for r in _rows_in_groups(db_session, fp, ["transitions"])] == [row.id]


@pytest.mark.parametrize("with_existing_enrichment", ENRICHMENT_BRANCHES)
@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_batch_generic_enrichment_row_is_marked_not_dedup(
    db_session, test_app, with_existing_enrichment
):
    """Generic batch enrichment rows are enrichment events, not dedup
    (same rule as _enrich_entity: is_dedup = False, not NULL)."""
    fp = _fingerprint()
    if with_existing_enrichment:
        _seed_existing_enrichment(db_session, fp)
    _batch_enrich(db_session, fp, {"environment": "prod"}, ActionType.GENERIC_ENRICH)

    row = _batch_audit_row(db_session, fp)
    assert row.is_dedup is False
    assert row.status is None

    assert [r.id for r in _rows_in_groups(db_session, fp, ["enrichment"])] == [row.id]
    assert _rows_in_groups(db_session, fp, ["dedup"]) == []


@pytest.mark.parametrize("with_existing_enrichment", ENRICHMENT_BRANCHES)
@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_batch_non_status_action_leaves_columns_null(
    db_session, test_app, with_existing_enrichment
):
    fp = _fingerprint()
    if with_existing_enrichment:
        _seed_existing_enrichment(db_session, fp)
    _batch_enrich(
        db_session, fp, {"ticket_url": "https://tickets/1"}, ActionType.TICKET_ASSIGNED
    )

    row = _batch_audit_row(db_session, fp)
    assert row.status is None
    assert row.is_dedup is None


@pytest.mark.parametrize("with_existing_enrichment", ENRICHMENT_BRANCHES)
@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_batch_invalid_status_value_writes_null(
    db_session, test_app, with_existing_enrichment
):
    """An arbitrary status string must not raise nor be stored (same rule
    as alert_audit_status on the single-alert path)."""
    fp = _fingerprint()
    if with_existing_enrichment:
        _seed_existing_enrichment(db_session, fp)
    _batch_enrich(db_session, fp, {"status": "bogus"}, ActionType.MANUAL_STATUS_CHANGE)

    row = _batch_audit_row(db_session, fp)
    assert row.status is None
    assert row.is_dedup is None


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_batch_applies_the_status_to_every_fingerprint(db_session, test_app):
    """One batch call, several fingerprints: the status is computed once and
    stored on the audit row of every fingerprint of the call."""
    fingerprints = [_fingerprint(), _fingerprint()]
    _seed_existing_enrichment(db_session, fingerprints[1])

    core_db.batch_enrich(
        SINGLE_TENANT_UUID,
        fingerprints,
        {"status": "firing"},
        ActionType.MANUAL_STATUS_CHANGE,
        "admin@keephq",
        "batch enrich alert status manually changed",
    )

    for fingerprint in fingerprints:
        row = _batch_audit_row(db_session, fingerprint)
        assert row.status == "firing"
        assert [
            r.id for r in _rows_in_groups(db_session, fingerprint, ["transitions"])
        ] == [row.id]


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_batch_enrich_route_status_change_is_visible_in_transitions(
    db_session, client, test_app, create_alert
):
    """Route-level regression: the keep-ui "Change status" modal (POST
    /alerts/batch_enrich by a signed-in user) changes an existing alert to
    firing, and the timeline query groups=transitions must return the
    "alert status manually changed" row."""
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))
    response = client.post(
        "/alerts/batch_enrich",
        headers=_admin_bearer(),  # session user: no api key name -> MANUAL_* action
        json={"enrichments": {"status": "firing"}, "fingerprints": [fp]},
    )
    assert response.status_code == 200

    entries = client.get(
        f"/alerts/{fp}/audit", params={"groups": "transitions"}, headers=AUTH
    ).json()
    status_change_entries = [
        entry for entry in entries if entry["action"] == MANUAL_STATUS_CHANGE
    ]
    assert len(status_change_entries) == 1
    assert status_change_entries[0]["status"] == "firing"


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_assign_writes_acknowledge_without_status(
    db_session, client, test_app, create_alert
):
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))
    response = client.post(
        f"/alerts/{fp}/assign/{datetime.now(timezone.utc).isoformat()}",
        headers=AUTH,
    )
    assert response.status_code == 200

    rows = _rows_by_action(db_session, fp)

    # the assign route enriches the alert with status=acknowledged, but the
    # ACKNOWLEDGE audit row itself is not a status-change row (the status
    # group matches it by action)
    assert rows[ACKNOWLEDGE][0].status is None
    assert rows[ACKNOWLEDGE][0].is_dedup is None


def test_alert_audit_status_helper():
    """The validation helper behind the write paths."""
    from keep.api.models.db.alert import alert_audit_status

    assert alert_audit_status("firing") == "firing"
    assert alert_audit_status(AlertStatus.ACKNOWLEDGED) == "acknowledged"
    assert alert_audit_status(None) is None
    assert alert_audit_status("bogus") is None
    assert alert_audit_status("") is None
