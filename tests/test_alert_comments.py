"""
Integration tests for the alert comments API.

Endpoints and behavior under test:
- POST /alerts/{fingerprint}/comments (happy path, validation, 404)
- GET /alerts/{fingerprint}/comments (empty thread, ordering, pagination,
  legacy note rows, grouping protection, tenant isolation)
- comments_count on the AlertDto returned by GET /alerts

Modeled on tests/test_oidc_auth.py and tests/test_enrichments.py: NO_AUTH
single tenant app, in-memory sqlite via the db_session fixture. Each test
uses a unique fingerprint (uuid suffix) to avoid cross-test interference.
"""

import time
import uuid
from datetime import datetime, timezone

import pytest

from keep.api.core.dependencies import SINGLE_TENANT_EMAIL, SINGLE_TENANT_UUID
from keep.api.models.action_type import ActionType
from keep.api.models.alert import AlertStatus
from keep.api.models.db.alert import AlertAudit
from keep.api.models.db.tenant import Tenant
from tests.fixtures.client import client, setup_api_key, test_app  # noqa: F401

COMMENT_ACTION = ActionType.COMMENT.value
AUTH = {"x-api-key": "some-key"}  # unknown key in NO_AUTH -> single tenant admin


def _fingerprint(prefix="fp-comments"):
    """Unique fingerprint per test to avoid cross-test interference."""
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def _add_comment(client, fingerprint, text):
    return client.post(
        f"/alerts/{fingerprint}/comments",
        headers=AUTH,
        json={"comment": text},
    )


def _get_comments(client, fingerprint, query=""):
    return client.get(f"/alerts/{fingerprint}/comments{query}", headers=AUTH)


def _make_alert(create_alert, fingerprint, tenant_id=SINGLE_TENANT_UUID):
    create_alert(
        fingerprint,
        AlertStatus.FIRING,
        datetime.now(timezone.utc),
        tenant_id=tenant_id,
    )


def _descriptions(entries):
    return [entry["description"] for entry in entries]


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_add_comment_returns_201_and_persists(
    db_session, client, test_app, create_alert
):
    fp = _fingerprint("fp-happy")
    _make_alert(create_alert, fp)

    response = _add_comment(client, fp, "  please investigate the spike  ")

    assert response.status_code == 201
    body = response.json()
    # description is the pure stripped text, no prefix and no html/markdown
    assert body["description"] == "please investigate the spike"
    # user_id is the authenticated email (single tenant admin in NO_AUTH)
    assert body["user_id"] == SINGLE_TENANT_EMAIL
    assert body["action"] == COMMENT_ACTION
    assert body["fingerprint"] == fp
    assert body["id"]
    assert body["timestamp"]
    # no @mention was present
    assert body["mentions"] is None

    # the row is persisted and served back by GET
    fetched = _get_comments(client, fp)
    assert fetched.status_code == 200
    entries = fetched.json()
    assert len(entries) == 1
    assert entries[0]["description"] == "please investigate the spike"
    assert entries[0]["user_id"] == SINGLE_TENANT_EMAIL
    assert entries[0]["action"] == COMMENT_ACTION

    # and the row really landed in the alert_audit table (filter by action:
    # alert ingestion itself also writes an audit row for this fingerprint)
    rows = (
        db_session.query(AlertAudit)
        .filter(AlertAudit.fingerprint == fp)
        .filter(AlertAudit.action == COMMENT_ACTION)
        .all()
    )
    assert len(rows) == 1
    assert rows[0].description == "please investigate the spike"
    assert rows[0].user_id == SINGLE_TENANT_EMAIL


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_add_comment_empty_string_is_rejected(
    db_session, client, test_app, create_alert
):
    fp = _fingerprint("fp-empty")
    _make_alert(create_alert, fp)

    response = _add_comment(client, fp, "")

    assert response.status_code == 400
    assert response.json() == {
        "detail": "Comment must be between 1 and 4096 characters"
    }


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_add_comment_whitespace_only_is_rejected(
    db_session, client, test_app, create_alert
):
    fp = _fingerprint("fp-ws")
    _make_alert(create_alert, fp)

    response = _add_comment(client, fp, "   \n\t  ")

    assert response.status_code == 400
    assert response.json() == {
        "detail": "Comment must be between 1 and 4096 characters"
    }


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_add_comment_over_max_length_is_rejected(
    db_session, client, test_app, create_alert
):
    fp = _fingerprint("fp-toolong")
    _make_alert(create_alert, fp)

    response = _add_comment(client, fp, "x" * 4097)

    assert response.status_code == 400
    assert response.json() == {
        "detail": "Comment must be between 1 and 4096 characters"
    }


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_add_comment_max_length_is_accepted(db_session, client, test_app, create_alert):
    fp = _fingerprint("fp-maxlen")
    _make_alert(create_alert, fp)

    response = _add_comment(client, fp, "x" * 4096)

    assert response.status_code == 201
    assert response.json()["description"] == "x" * 4096
    assert len(_get_comments(client, fp).json()) == 1


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_add_comment_unknown_fingerprint_is_404(db_session, client, test_app):
    fp = _fingerprint("fp-ghost")

    response = _add_comment(client, fp, "nobody will see this")

    assert response.status_code == 404
    assert response.json() == {"detail": "Alert not found"}


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_get_comments_unknown_fingerprint_is_404(db_session, client, test_app):
    fp = _fingerprint("fp-ghost")

    response = _get_comments(client, fp)

    assert response.status_code == 404
    assert response.json() == {"detail": "Alert not found"}


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_get_comments_empty_thread_returns_empty_list(
    db_session, client, test_app, create_alert
):
    fp = _fingerprint("fp-nocomments")
    _make_alert(create_alert, fp)

    response = _get_comments(client, fp)

    assert response.status_code == 200
    assert response.json() == []


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_get_comments_ordered_ascending(db_session, client, test_app, create_alert):
    fp = _fingerprint("fp-order")
    _make_alert(create_alert, fp)

    texts = ["first comment", "second comment", "third comment"]
    for text in texts:
        # small sleep so each audit row gets a strictly increasing timestamp
        time.sleep(0.01)
        assert _add_comment(client, fp, text).status_code == 201

    response = _get_comments(client, fp)

    assert response.status_code == 200
    entries = response.json()
    assert _descriptions(entries) == texts
    timestamps = [entry["timestamp"] for entry in entries]
    assert timestamps == sorted(timestamps)


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_get_comments_pagination(db_session, client, test_app, create_alert):
    fp = _fingerprint("fp-page")
    _make_alert(create_alert, fp)

    texts = [f"comment number {i}" for i in range(1, 6)]
    for text in texts:
        time.sleep(0.01)
        assert _add_comment(client, fp, text).status_code == 201

    # first page
    response = _get_comments(client, fp, "?limit=2&offset=0")
    assert response.status_code == 200
    assert _descriptions(response.json()) == texts[0:2]

    # last element
    response = _get_comments(client, fp, "?limit=2&offset=4")
    assert response.status_code == 200
    assert _descriptions(response.json()) == texts[4:]

    # offset past the end
    response = _get_comments(client, fp, "?offset=5")
    assert response.status_code == 200
    assert response.json() == []

    # limit above the maximum -> framework-level validation error
    response = _get_comments(client, fp, "?limit=201")
    assert response.status_code == 422

    # limit below the minimum -> framework-level validation error
    response = _get_comments(client, fp, "?limit=0")
    assert response.status_code == 422

    # negative offset -> framework-level validation error
    response = _get_comments(client, fp, "?offset=-1")
    assert response.status_code == 422

    # maximum allowed limit passes
    response = _get_comments(client, fp, "?limit=200")
    assert response.status_code == 200
    assert _descriptions(response.json()) == texts


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_legacy_note_row_counts_as_comment(db_session, client, test_app, create_alert):
    """Rows written by the legacy note endpoint share the COMMENT action and
    must appear in the thread and be counted as comments."""
    fp = _fingerprint("fp-legacy")
    _make_alert(create_alert, fp)

    response = client.post(
        "/alerts/enrich/note",
        headers=AUTH,
        json={"note": "legacy note text", "fingerprint": fp},
    )
    assert response.status_code == 200
    # the note endpoint swallows errors and reports them in the body
    assert response.json() == {"status": "ok"}

    fetched = _get_comments(client, fp)
    assert fetched.status_code == 200
    entries = fetched.json()
    assert len(entries) == 1
    assert entries[0]["action"] == COMMENT_ACTION
    assert entries[0]["description"] == (
        f"Comment added by {SINGLE_TENANT_EMAIL} - legacy note text"
    )

    # legacy rows are counted by comments_count as well
    alerts = client.get("/alerts", headers=AUTH).json()
    target = next(alert for alert in alerts if alert["fingerprint"] == fp)
    assert target["comments_count"] == 1


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_identical_consecutive_comments_are_not_merged(
    db_session, client, test_app, create_alert
):
    """AlertAuditDto.from_orm (used by the comments endpoint) must not merge
    identical consecutive comments the way from_orm_list does with " x2"."""
    fp = _fingerprint("fp-dup")
    _make_alert(create_alert, fp)

    assert _add_comment(client, fp, "same text").status_code == 201
    time.sleep(0.01)
    assert _add_comment(client, fp, "same text").status_code == 201

    entries = _get_comments(client, fp).json()

    assert len(entries) == 2
    assert _descriptions(entries) == ["same text", "same text"]
    # no grouping suffix was applied
    for entry in entries:
        assert "x2" not in entry["description"]
    # the two entries are distinct rows
    assert entries[0]["id"] != entries[1]["id"]


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_comments_count_on_get_alerts(db_session, client, test_app, create_alert):
    fp_a = _fingerprint("fp-count-a")
    fp_b = _fingerprint("fp-count-b")
    fp_c = _fingerprint("fp-count-c")
    _make_alert(create_alert, fp_a)
    _make_alert(create_alert, fp_b)
    _make_alert(create_alert, fp_c)

    assert _add_comment(client, fp_a, "a one").status_code == 201
    assert _add_comment(client, fp_a, "a two").status_code == 201
    assert _add_comment(client, fp_b, "b one").status_code == 201

    alerts = client.get("/alerts", headers=AUTH).json()
    counts = {alert["fingerprint"]: alert["comments_count"] for alert in alerts}

    assert counts[fp_a] == 2
    assert counts[fp_b] == 1
    # an alert with no comments reports 0, not None / missing
    assert counts[fp_c] == 0


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_tenant_isolation(db_session, client, test_app, create_alert):
    """A second tenant can neither see nor comment on another tenant's alert."""
    tenant_b = f"tenant-b-{uuid.uuid4().hex[:12]}"
    db_session.add(Tenant(id=tenant_b, name="tenant-b", created_by="tests@keephq.dev"))
    db_session.commit()
    setup_api_key(db_session, "key-tenant-b", tenant_id=tenant_b)

    fp = _fingerprint("fp-tenant")
    _make_alert(create_alert, fp)  # alert belongs to the single (first) tenant
    assert _add_comment(client, fp, "tenant a comment").status_code == 201

    # tenant B cannot read the thread
    response = client.get(
        f"/alerts/{fp}/comments", headers={"x-api-key": "key-tenant-b"}
    )
    assert response.status_code == 404
    assert response.json() == {"detail": "Alert not found"}

    # tenant B cannot add a comment either
    response = client.post(
        f"/alerts/{fp}/comments",
        headers={"x-api-key": "key-tenant-b"},
        json={"comment": "intruder comment"},
    )
    assert response.status_code == 404
    assert response.json() == {"detail": "Alert not found"}

    # and nothing was written for tenant A
    assert len(_get_comments(client, fp).json()) == 1


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_comments_survive_new_alert_occurrence(
    db_session, client, test_app, create_alert
):
    """Audit rows are independent of alert rows and enrichments: comments
    survive a new alert occurrence for the same fingerprint (partial dedup
    creates a new Alert row; the comment thread is untouched)."""
    fp = _fingerprint("fp-persist")
    _make_alert(create_alert, fp)
    assert _add_comment(client, fp, "comment before renewal").status_code == 201

    # a new occurrence of the same alert
    time.sleep(0.01)
    _make_alert(create_alert, fp)

    entries = _get_comments(client, fp).json()
    assert len(entries) == 1
    assert entries[0]["description"] == "comment before renewal"

    alerts = client.get("/alerts", headers=AUTH).json()
    target = next(alert for alert in alerts if alert["fingerprint"] == fp)
    assert target["comments_count"] == 1
