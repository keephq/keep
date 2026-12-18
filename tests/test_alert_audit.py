"""
Contract tests for the alert audit API.

Endpoints and behavior under test:
- GET /alerts/{fingerprint}/audit:
  - legacy default response (no parameters): adjacent identical rows
    collapse into one entry with an " xN" description suffix, an empty
    result is a 404 "Alert not found", and every entry carries the
    additive "status" field (null for non-transition rows)
- POST /alerts/audit (multiple fingerprints): unchanged - still collapses
  identical rows, every entry carries the "status" field
- derive_status: the pure function behind the additive "status" field

NO_AUTH single tenant app, in-memory sqlite via the db_session fixture.
Each test uses a unique fingerprint (uuid suffix) to avoid cross-test
interference. Rows that
need exact control over action, description or timestamp are inserted
directly into the alertaudit table.
"""

import json
import time
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from keep.api.core.dependencies import SINGLE_TENANT_UUID
from keep.api.models.action_type import ActionType
from keep.api.models.alert import AlertStatus
from keep.api.models.alert_audit import derive_status
from keep.api.models.db.alert import Alert, AlertAudit
from keep.api.models.db.tenant import Tenant
from tests.fixtures.client import client, setup_api_key, test_app  # noqa: F401

AUTH = {"x-api-key": "some-key"}  # unknown key in NO_AUTH -> single tenant admin

TRIGGERED = ActionType.TIGGERED.value  # "alert was triggered"
MANUAL_RESOLVE = ActionType.MANUAL_RESOLVE.value  # "alert manually resolved"
MANUAL_STATUS_CHANGE = ActionType.MANUAL_STATUS_CHANGE.value
API_STATUS_CHANGE = ActionType.API_STATUS_CHANGE.value
AUTOMATIC_RESOLVE = ActionType.AUTOMATIC_RESOLVE.value
API_AUTOMATIC_RESOLVE = ActionType.API_AUTOMATIC_RESOLVE.value
ACKNOWLEDGE = ActionType.ACKNOWLEDGE.value  # "alert acknowledged"
STATUS_UNENRICH = ActionType.STATUS_UNENRICH.value  # "alert status undone"
COMMENT = ActionType.COMMENT.value
UNCOMMENT = ActionType.UNCOMMENT.value
GENERIC_ENRICH = ActionType.GENERIC_ENRICH.value  # "alert enriched"
GENERIC_UNENRICH = ActionType.GENERIC_UNENRICH.value
DEDUPLICATED = ActionType.DEDUPLICATED.value  # "alert was deduplicated"

# The description keep itself writes for TIGGERED rows (process_event_task).
# The "recieved" typo is stored data and part of the parsing contract.
TRIGGERED_DESCRIPTION = "Alert recieved from provider with status {status}"


def _fingerprint(prefix="fp-audit"):
    """Unique fingerprint per test to avoid cross-test interference."""
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def _admin_bearer(email="admin@keephq"):
    """NO_AUTH bearer token: no api key name -> MANUAL_* audit actions."""
    payload = json.dumps({"tenant_id": SINGLE_TENANT_UUID, "user_id": email})
    return {"Authorization": f"Bearer {payload}"}


def _get_audit(client, fingerprint, params=None, headers=AUTH):
    return client.get(f"/alerts/{fingerprint}/audit", params=params, headers=headers)


def _post_audit(client, fingerprints, params=None, headers=AUTH):
    return client.post(
        "/alerts/audit", params=params, json=fingerprints, headers=headers
    )


def _make_alert(create_alert, fingerprint, status=AlertStatus.FIRING):
    """Ingest an alert occurrence; process_event writes the audit row
    (TIGGERED for any status except resolved, AUTOMATIC_RESOLVE for
    resolved) with a fixed "Alert recieved from provider with status ..."
    description."""
    create_alert(
        fingerprint, status, datetime.now(timezone.utc), tenant_id=SINGLE_TENANT_UUID
    )


def _make_bare_alert(db_session, fingerprint):
    """Insert an Alert row without writing any audit rows for it."""
    alert = Alert(
        tenant_id=SINGLE_TENANT_UUID,
        provider_type="test",
        provider_id="test",
        event={"fingerprint": fingerprint, "name": f"test-{fingerprint}"},
        fingerprint=fingerprint,
        alert_hash=None,
    )
    db_session.add(alert)
    db_session.commit()
    return alert


def _insert_audit(
    db_session, fingerprint, action, description, timestamp, status=None, is_dedup=None
):
    """Insert one alertaudit row with an exact action, description and
    timestamp (naive UTC, like the default_factory the model uses). The
    status and is_dedup columns default to NULL, like rows written before
    the columns existed."""
    row = AlertAudit(
        tenant_id=SINGLE_TENANT_UUID,
        fingerprint=fingerprint,
        timestamp=timestamp,
        user_id="system",
        action=action,
        description=description,
        status=status,
        is_dedup=is_dedup,
    )
    db_session.add(row)
    db_session.commit()
    return row


def _enrich_status(client, fingerprint, status):
    """Manual status change by a signed-in user (bearer token, no api key):
    resolved -> MANUAL_RESOLVE, anything else -> MANUAL_STATUS_CHANGE."""
    return client.post(
        "/alerts/enrich",
        headers=_admin_bearer(),
        json={"enrichments": {"status": status}, "fingerprint": fingerprint},
    )


def _add_comment(client, fingerprint, text):
    """The note enrichment endpoint is used here only as a convenient way
    to write a non-transition (COMMENT) audit row."""
    return client.post(
        "/alerts/enrich/note",
        headers=AUTH,
        json={"note": text, "fingerprint": fingerprint},
    )


# ---------------------------------------------------------------------------
# 1. derive_status unit tests
# ---------------------------------------------------------------------------


def test_derive_status_resolve_actions_map_to_resolved():
    for action in (
        ActionType.AUTOMATIC_RESOLVE,
        ActionType.MANUAL_RESOLVE,
        ActionType.API_AUTOMATIC_RESOLVE,
    ):
        assert derive_status(action, "any description") == "resolved"
        # plain string input, as stored in the alertaudit table
        assert derive_status(action.value, "any description") == "resolved"


def test_derive_status_triggered_parses_status_from_description():
    description = TRIGGERED_DESCRIPTION.format(status="firing")
    assert derive_status(ActionType.TIGGERED, description) == "firing"
    # raw string action behaves like the enum member
    assert derive_status(TRIGGERED, description) == "firing"
    assert (
        derive_status(TRIGGERED, TRIGGERED_DESCRIPTION.format(status="resolved"))
        == "resolved"
    )
    assert (
        derive_status(TRIGGERED, TRIGGERED_DESCRIPTION.format(status="pending"))
        == "pending"
    )


def test_derive_status_status_change_parses_status_from_description():
    assert (
        derive_status(
            ActionType.MANUAL_STATUS_CHANGE,
            "Alert status was changed to acknowledged by user@keephq",
        )
        == "acknowledged"
    )
    assert (
        derive_status(
            API_STATUS_CHANGE, "Alert status was changed to suppressed by API `my-key`"
        )
        == "suppressed"
    )


def test_derive_status_invalid_status_word_is_none():
    # a parsed value that is not an AlertStatus must not leak through
    assert (
        derive_status(TRIGGERED, TRIGGERED_DESCRIPTION.format(status="flapping"))
        is None
    )
    assert (
        derive_status(
            MANUAL_STATUS_CHANGE, "Alert status was changed to flapping by a@b"
        )
        is None
    )


def test_derive_status_unrelated_actions_are_none():
    # even a description that contains a parsable status phrase stays None
    assert derive_status(ActionType.COMMENT, TRIGGERED_DESCRIPTION) is None
    assert derive_status(ActionType.GENERIC_ENRICH, "Alert enriched by someone") is None
    # an action value outside the enum is None as well
    assert derive_status("totally unknown action", "anything") is None


def test_derive_status_description_without_status_is_none():
    assert derive_status(TRIGGERED, "no status mentioned here") is None
    assert derive_status(TRIGGERED, "") is None
    assert derive_status(TRIGGERED, None) is None
    assert derive_status(MANUAL_STATUS_CHANGE, "unrelated text") is None


# ---------------------------------------------------------------------------
# 2. Legacy behavior unchanged (no query parameters)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_audit_default_collapses_adjacent_identical_rows_with_xn(
    db_session, client, test_app, create_alert
):
    fp = _fingerprint()
    _make_alert(create_alert, fp)
    time.sleep(0.01)
    _make_alert(create_alert, fp)  # two identical adjacent TIGGERED rows

    response = _get_audit(client, fp)

    assert response.status_code == 200
    entries = response.json()
    assert len(entries) == 1
    assert entries[0]["action"] == TRIGGERED
    assert entries[0]["description"].endswith(" x2")
    base_description = entries[0]["description"].removesuffix(" x2")
    assert base_description == TRIGGERED_DESCRIPTION.format(status="firing")
    # derived status works on the collapsed description too
    assert entries[0]["status"] == "firing"


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_audit_default_collapse_is_adjacent_only(
    db_session, client, test_app, create_alert
):
    """Identical rows separated by another action are not collapsed."""
    fp = _fingerprint()
    _make_alert(create_alert, fp)
    time.sleep(0.01)
    # The separator row is inserted directly: the note enrichment endpoint
    # would also write an "alert enrichments disposed" row when the next
    # alert is ingested, which is not what this test is about.
    _insert_audit(db_session, fp, COMMENT, "comment row middle", datetime.utcnow())
    time.sleep(0.01)
    _make_alert(create_alert, fp)  # identical to the first row, not adjacent

    entries = _get_audit(client, fp).json()

    assert len(entries) == 3
    assert [entry["action"] for entry in entries] == [TRIGGERED, COMMENT, TRIGGERED]
    assert not any(" x2" in entry["description"] for entry in entries)


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_audit_default_unknown_fingerprint_is_404(db_session, client, test_app):
    response = _get_audit(client, _fingerprint())

    assert response.status_code == 404
    assert response.json() == {"detail": "Alert not found"}


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_audit_default_fingerprint_without_audit_rows_is_404(
    db_session, client, test_app
):
    """An alert that exists but has no audit rows is the same 404."""
    fp = _fingerprint()
    _make_bare_alert(db_session, fp)

    response = _get_audit(client, fp)

    assert response.status_code == 404
    assert response.json() == {"detail": "Alert not found"}


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_audit_default_status_field_is_additive_on_legacy_response(
    db_session, client, test_app, create_alert
):
    """Every legacy entry gains "status": transition rows derive it from
    the stored description, non-transition rows report null."""
    fp = _fingerprint()
    _make_alert(create_alert, fp)  # TIGGERED, firing
    time.sleep(0.01)
    _make_alert(create_alert, fp, AlertStatus.RESOLVED)  # AUTOMATIC_RESOLVE
    time.sleep(0.01)
    _make_alert(create_alert, fp, AlertStatus.FIRING)  # TIGGERED again
    time.sleep(0.01)
    assert _enrich_status(client, fp, "acknowledged").status_code == 200
    time.sleep(0.01)
    assert _add_comment(client, fp, "just a comment").status_code == 200

    entries = _get_audit(client, fp).json()

    assert len(entries) == 5
    by_action = {}
    for entry in entries:
        by_action.setdefault(entry["action"], []).append(entry["status"])
    # the resolved ingestion writes an AUTOMATIC_RESOLVE row, not a TIGGERED
    # one, so the two TIGGERED rows are both firing (newest first)
    assert by_action[TRIGGERED] == ["firing", "firing"]
    assert by_action[AUTOMATIC_RESOLVE] == ["resolved"]
    assert by_action[MANUAL_STATUS_CHANGE] == ["acknowledged"]
    assert by_action[COMMENT] == [None]


# ---------------------------------------------------------------------------
# 3. tenant isolation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_audit_tenant_isolation(db_session, client, test_app, create_alert):
    """Another tenant cannot read the fingerprint's audit."""
    tenant_b = f"tenant-b-{uuid.uuid4().hex[:12]}"
    db_session.add(Tenant(id=tenant_b, name="tenant-b", created_by="tests@keephq.dev"))
    db_session.commit()
    setup_api_key(db_session, "key-tenant-b", tenant_id=tenant_b)
    tenant_b_auth = {"x-api-key": "key-tenant-b"}

    fp = _fingerprint()
    _make_alert(create_alert, fp)  # alert and audit belong to the single tenant

    response = _get_audit(client, fp, headers=tenant_b_auth)
    assert response.status_code == 404
    assert response.json() == {"detail": "Alert not found"}

    # the owning tenant still reads its own audit
    entries = _get_audit(client, fp).json()
    assert len(entries) == 1
    assert entries[0]["action"] == TRIGGERED


# ---------------------------------------------------------------------------
# 4. POST /alerts/audit (multiple fingerprints) is unchanged
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_audit_post_collapses_identical_rows_and_adds_status(
    db_session, client, test_app, create_alert
):
    fp_a = _fingerprint("fp-audit-post-a")
    fp_b = _fingerprint("fp-audit-post-b")
    _make_alert(create_alert, fp_a)
    time.sleep(0.01)
    _make_alert(create_alert, fp_a)  # identical adjacent rows for fp_a
    _make_alert(create_alert, fp_b)

    response = _post_audit(client, [fp_a, fp_b])

    assert response.status_code == 200
    entries = response.json()
    # three rows total: fp_a's two identical ones collapse into one entry
    assert len(entries) == 2
    assert {entry["fingerprint"] for entry in entries} == {fp_a, fp_b}
    # fp_a's identical rows still collapse into one " x2" entry
    fp_a_entries = [entry for entry in entries if entry["fingerprint"] == fp_a]
    assert len(fp_a_entries) == 1
    assert fp_a_entries[0]["description"].endswith(" x2")
    assert fp_a_entries[0]["status"] == "firing"
    # fp_b's single row carries no suffix
    fp_b_entries = [entry for entry in entries if entry["fingerprint"] == fp_b]
    assert len(fp_b_entries) == 1
    assert fp_b_entries[0]["description"] == TRIGGERED_DESCRIPTION.format(
        status="firing"
    )
    # the additive status field is present on POST responses too
    assert all("status" in entry for entry in entries)


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_audit_post_unknown_fingerprint_is_404(db_session, client, test_app):
    response = _post_audit(client, [_fingerprint("fp-audit-post-ghost")])

    assert response.status_code == 404
    assert response.json() == {"detail": "Alert not found"}


# ---------------------------------------------------------------------------
# 5. the stored status wins over the derived one
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_dto_prefers_stored_status_over_derived(db_session, client, test_app):
    """The stored status column wins over the description-derived fallback:
    a row whose description would parse to "resolved" but whose column says
    "acknowledged" reports "acknowledged"; a row with a NULL column still
    falls back to the description."""
    fp = _fingerprint()
    _make_bare_alert(db_session, fp)
    base = datetime(2026, 1, 1, 12, 0, 0)
    _insert_audit(
        db_session,
        fp,
        MANUAL_STATUS_CHANGE,
        "Alert status was changed to resolved by user@keephq",
        base,
        status="acknowledged",
    )
    _insert_audit(
        db_session,
        fp,
        MANUAL_STATUS_CHANGE,
        "Alert status was changed to suppressed by user@keephq",
        base + timedelta(minutes=1),
        status=None,
    )

    entries = _get_audit(client, fp).json()

    assert [entry["status"] for entry in entries] == ["suppressed", "acknowledged"]
