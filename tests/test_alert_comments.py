"""
Integration tests for the alert comments API (alertcomment table).

Endpoints and behavior under test:
- POST /alerts/{fingerprint}/comments (happy path, validation, 404,
  dual-write into alertcomment + audit echo)
- GET /alerts/{fingerprint}/comments (empty thread, ordering, pagination,
  tenant isolation)
- PATCH /alerts/{fingerprint}/comments/{comment_id} (author or admin,
  edited marker, audit echo)
- DELETE /alerts/{fingerprint}/comments/{comment_id} (author or admin,
  audit echo)
- comments_count on the AlertDto returned by GET /alerts
- legacy notes are NOT comments: their audit rows are neither served in
  the thread nor counted

Modeled on tests/test_oidc_auth.py and tests/test_enrichments.py: NO_AUTH
single tenant app, in-memory sqlite via the db_session fixture. Each test
uses a unique fingerprint (uuid suffix) to avoid cross-test interference.

Rights (author-or-admin): in NO_AUTH every request authenticates as the
single tenant admin (unknown api keys included), and per-tenant api keys
always resolve to that same admin email. So:
- the "admin edits/deletes someone else's comment" rule is exercised over
  HTTP with a crafted NO_AUTH bearer token carrying a different user_id
  (role is always admin on that path);
- the "non-author non-admin gets 403" rule cannot be expressed over HTTP
  in this mode and is covered at the unit level by calling the route
  functions directly with a crafted AuthenticatedEntity.
"""

import json
import time
import uuid
from datetime import datetime, timezone

import pytest
from fastapi import HTTPException

from keep.api.core.dependencies import SINGLE_TENANT_EMAIL, SINGLE_TENANT_UUID
from keep.identitymanager.authenticatedentity import AuthenticatedEntity
from keep.api.models.action_type import ActionType
from keep.api.models.alert import AlertStatus
from keep.api.models.db.alert import AlertAudit, AlertComment
from keep.api.models.db.tenant import Tenant
from tests.fixtures.client import client, setup_api_key, test_app  # noqa: F401

COMMENT_ACTION = ActionType.COMMENT.value  # "a comment was added to the alert"
COMMENT_EDIT_ACTION = ActionType.COMMENT_EDIT.value  # "a comment was edited"
UNCOMMENT_ACTION = ActionType.UNCOMMENT.value  # "a comment was removed from the alert"
AUTH = {"x-api-key": "some-key"}  # unknown key in NO_AUTH -> single tenant admin


def _fingerprint(prefix="fp-comments"):
    """Unique fingerprint per test to avoid cross-test interference."""
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def _admin_bearer(email):
    """NO_AUTH bearer token for an arbitrary admin user of the single tenant."""
    payload = json.dumps({"tenant_id": SINGLE_TENANT_UUID, "user_id": email})
    return {"Authorization": f"Bearer {payload}"}


def _add_comment(client, fingerprint, text, headers=AUTH):
    return client.post(
        f"/alerts/{fingerprint}/comments",
        headers=headers,
        json={"comment": text},
    )


def _get_comments(client, fingerprint, query=""):
    return client.get(f"/alerts/{fingerprint}/comments{query}", headers=AUTH)


def _edit_comment(client, fingerprint, comment_id, text, headers=AUTH):
    return client.patch(
        f"/alerts/{fingerprint}/comments/{comment_id}",
        headers=headers,
        json={"comment": text},
    )


def _delete_comment(client, fingerprint, comment_id, headers=AUTH):
    return client.delete(
        f"/alerts/{fingerprint}/comments/{comment_id}",
        headers=headers,
    )


def _make_alert(create_alert, fingerprint, tenant_id=SINGLE_TENANT_UUID):
    create_alert(
        fingerprint,
        AlertStatus.FIRING,
        datetime.now(timezone.utc),
        tenant_id=tenant_id,
    )


def _texts(entries):
    return [entry["comment"] for entry in entries]


def _comments_count(client, fingerprint):
    alerts = client.get("/alerts", headers=AUTH).json()
    target = next(alert for alert in alerts if alert["fingerprint"] == fingerprint)
    return target["comments_count"]


def _comment_audit_rows(db_session, fingerprint, action):
    """Audit rows for one action; alert ingestion writes other audit rows
    for the same fingerprint, so always filter by action."""
    return (
        db_session.query(AlertAudit)
        .filter(AlertAudit.fingerprint == fingerprint)
        .filter(AlertAudit.action == action)
        .all()
    )


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_add_comment_returns_201_and_persists(
    db_session, client, test_app, create_alert
):
    fp = _fingerprint("fp-happy")
    _make_alert(create_alert, fp)

    response = _add_comment(client, fp, "  please investigate the spike  ")

    assert response.status_code == 201
    body = response.json()
    # the DTO carries the pure stripped text, no prefix and no html/markdown
    assert body["comment"] == "please investigate the spike"
    # user_id is the authenticated email (single tenant admin in NO_AUTH)
    assert body["user_id"] == SINGLE_TENANT_EMAIL
    assert body["fingerprint"] == fp
    assert body["id"]
    assert body["created_at"]
    # a fresh comment was never edited
    assert body["edited"] is False
    assert body["edited_at"] is None

    # the row is persisted and served back by GET
    fetched = _get_comments(client, fp)
    assert fetched.status_code == 200
    entries = fetched.json()
    assert len(entries) == 1
    assert entries[0]["comment"] == "please investigate the spike"
    assert entries[0]["user_id"] == SINGLE_TENANT_EMAIL
    assert entries[0]["id"] == body["id"]

    # the row really landed in the alertcomment table
    rows = (
        db_session.query(AlertComment)
        .filter(AlertComment.fingerprint == fp)
        .all()
    )
    assert len(rows) == 1
    assert rows[0].comment == "please investigate the spike"
    assert rows[0].user_id == SINGLE_TENANT_EMAIL

    # dual-write: an audit echo exists with the COMMENT action and the pure
    # text as description (alert ingestion itself also writes audit rows for
    # this fingerprint, hence the filter by action)
    echo = _comment_audit_rows(db_session, fp, COMMENT_ACTION)
    assert len(echo) == 1
    assert echo[0].description == "please investigate the spike"
    assert echo[0].user_id == SINGLE_TENANT_EMAIL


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
    assert response.json()["comment"] == "x" * 4096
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
        # small sleep so each row gets a strictly increasing created_at
        time.sleep(0.01)
        assert _add_comment(client, fp, text).status_code == 201

    response = _get_comments(client, fp)

    assert response.status_code == 200
    entries = response.json()
    assert _texts(entries) == texts
    created = [entry["created_at"] for entry in entries]
    assert created == sorted(created)
    assert len({entry["id"] for entry in entries}) == len(entries)


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_identical_consecutive_comments_are_not_merged(
    db_session, client, test_app, create_alert
):
    """Every comment is its own alertcomment row: identical consecutive
    comments must stay distinct, no " x2" grouping suffix."""
    fp = _fingerprint("fp-dup")
    _make_alert(create_alert, fp)

    assert _add_comment(client, fp, "same text").status_code == 201
    time.sleep(0.01)
    assert _add_comment(client, fp, "same text").status_code == 201

    entries = _get_comments(client, fp).json()

    assert len(entries) == 2
    assert _texts(entries) == ["same text", "same text"]
    for entry in entries:
        assert "x2" not in entry["comment"]
    # the two entries are distinct rows
    assert entries[0]["id"] != entries[1]["id"]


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
    assert _texts(response.json()) == texts[0:2]

    # middle slice
    response = _get_comments(client, fp, "?limit=2&offset=1")
    assert response.status_code == 200
    assert _texts(response.json()) == texts[1:3]

    # last element
    response = _get_comments(client, fp, "?limit=2&offset=4")
    assert response.status_code == 200
    assert _texts(response.json()) == texts[4:]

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
    assert _texts(response.json()) == texts


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_note_is_not_a_comment(db_session, client, test_app, create_alert):
    """The note flow still writes a COMMENT audit row, but notes are a
    rejected feature: the audit row is neither served in the thread nor
    counted as a comment."""
    fp = _fingerprint("fp-note")
    _make_alert(create_alert, fp)

    response = client.post(
        "/alerts/enrich/note",
        headers=AUTH,
        json={"note": "legacy note text", "fingerprint": fp},
    )
    assert response.status_code == 200
    # the note endpoint swallows errors and reports them in the body
    assert response.json() == {"status": "ok"}

    # the audit echo was written ...
    echo = _comment_audit_rows(db_session, fp, COMMENT_ACTION)
    assert len(echo) == 1
    assert "legacy note text" in echo[0].description

    # ... but the thread comes from the alertcomment table only
    fetched = _get_comments(client, fp)
    assert fetched.status_code == 200
    assert fetched.json() == []

    # and notes are not counted either
    assert _comments_count(client, fp) == 0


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
    """A second tenant can neither see nor comment on, edit or delete
    another tenant's comment."""
    tenant_b = f"tenant-b-{uuid.uuid4().hex[:12]}"
    db_session.add(Tenant(id=tenant_b, name="tenant-b", created_by="tests@keephq.dev"))
    db_session.commit()
    setup_api_key(db_session, "key-tenant-b", tenant_id=tenant_b)
    tenant_b_auth = {"x-api-key": "key-tenant-b"}

    fp = _fingerprint("fp-tenant")
    _make_alert(create_alert, fp)  # alert belongs to the single (first) tenant
    created = _add_comment(client, fp, "tenant a comment")
    assert created.status_code == 201
    comment_id = created.json()["id"]

    # tenant B cannot read the thread
    response = client.get(f"/alerts/{fp}/comments", headers=tenant_b_auth)
    assert response.status_code == 404
    assert response.json() == {"detail": "Alert not found"}

    # tenant B cannot add a comment either
    response = client.post(
        f"/alerts/{fp}/comments",
        headers=tenant_b_auth,
        json={"comment": "intruder comment"},
    )
    assert response.status_code == 404
    assert response.json() == {"detail": "Alert not found"}

    # tenant B cannot edit or delete tenant A's comment: the comment lookup
    # is tenant scoped, so the answer is 404 (not 403) and happens before
    # any rights check
    response = client.patch(
        f"/alerts/{fp}/comments/{comment_id}",
        headers=tenant_b_auth,
        json={"comment": "hacked"},
    )
    assert response.status_code == 404
    assert response.json() == {"detail": "Comment not found"}

    response = client.delete(
        f"/alerts/{fp}/comments/{comment_id}",
        headers=tenant_b_auth,
    )
    assert response.status_code == 404
    assert response.json() == {"detail": "Comment not found"}

    # and nothing was written or changed for tenant A
    entries = client.get(f"/alerts/{fp}/comments", headers=AUTH).json()
    assert len(entries) == 1
    assert entries[0]["comment"] == "tenant a comment"


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_comments_survive_new_alert_occurrence(
    db_session, client, test_app, create_alert
):
    """Comments are rows of the alertcomment table keyed by fingerprint:
    they survive a new alert occurrence for the same fingerprint (partial
    dedup creates a new Alert row; the comment thread is untouched)."""
    fp = _fingerprint("fp-persist")
    _make_alert(create_alert, fp)
    assert _add_comment(client, fp, "comment before renewal").status_code == 201

    # a new occurrence of the same alert
    time.sleep(0.01)
    _make_alert(create_alert, fp)

    entries = _get_comments(client, fp).json()
    assert len(entries) == 1
    assert entries[0]["comment"] == "comment before renewal"

    assert _comments_count(client, fp) == 1


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_author_edits_own_comment(db_session, client, test_app, create_alert):
    """PATCH by the author: comment text changes, the edited marker flips,
    and an audit echo with the COMMENT_EDIT action is written."""
    fp = _fingerprint("fp-edit-own")
    _make_alert(create_alert, fp)
    created = _add_comment(client, fp, "original text")
    assert created.status_code == 201
    comment_id = created.json()["id"]

    response = _edit_comment(client, fp, comment_id, "  edited text  ")

    assert response.status_code == 200
    body = response.json()
    # the text is the stripped new text
    assert body["comment"] == "edited text"
    assert body["id"] == comment_id
    assert body["edited"] is True
    assert body["edited_at"] is not None

    # the thread serves the edited text, and only one comment exists
    entries = _get_comments(client, fp).json()
    assert len(entries) == 1
    assert entries[0]["comment"] == "edited text"
    assert entries[0]["edited"] is True

    # the row was updated in place, not duplicated
    rows = (
        db_session.query(AlertComment)
        .filter(AlertComment.fingerprint == fp)
        .all()
    )
    assert len(rows) == 1
    assert rows[0].comment == "edited text"
    assert rows[0].edited_at is not None

    # dual-write: the edit audit echo exists
    echo = _comment_audit_rows(db_session, fp, COMMENT_EDIT_ACTION)
    assert len(echo) == 1
    assert echo[0].description == (
        f"Comment edited by {SINGLE_TENANT_EMAIL} - edited text"
    )


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_author_deletes_own_comment(db_session, client, test_app, create_alert):
    """DELETE by the author: 204, the row is gone from the table and the
    thread, the count decrements, and an UNCOMMENT audit echo remains."""
    fp = _fingerprint("fp-delete-own")
    _make_alert(create_alert, fp)
    created = _add_comment(client, fp, "doomed comment")
    assert created.status_code == 201
    comment_id = created.json()["id"]
    assert _comments_count(client, fp) == 1

    response = _delete_comment(client, fp, comment_id)

    assert response.status_code == 204

    # the row is gone from the table
    rows = (
        db_session.query(AlertComment)
        .filter(AlertComment.fingerprint == fp)
        .all()
    )
    assert rows == []

    # and from the thread
    assert _get_comments(client, fp).json() == []
    assert _comments_count(client, fp) == 0

    # dual-write: the deletion audit echo remains
    echo = _comment_audit_rows(db_session, fp, UNCOMMENT_ACTION)
    assert len(echo) == 1
    assert echo[0].description == f"Comment deleted by {SINGLE_TENANT_EMAIL}"


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_edit_unknown_comment_is_404(db_session, client, test_app, create_alert):
    fp = _fingerprint("fp-edit-ghost")
    _make_alert(create_alert, fp)

    response = _edit_comment(client, fp, uuid.uuid4(), "irrelevant")

    assert response.status_code == 404
    assert response.json() == {"detail": "Comment not found"}


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_edit_comment_of_other_fingerprint_is_404(
    db_session, client, test_app, create_alert
):
    """A comment_id from another fingerprint must not be editable through
    this alert's path."""
    fp_a = _fingerprint("fp-edit-a")
    fp_b = _fingerprint("fp-edit-b")
    _make_alert(create_alert, fp_a)
    _make_alert(create_alert, fp_b)

    created = _add_comment(client, fp_b, "belongs to b")
    comment_id = created.json()["id"]

    response = _edit_comment(client, fp_a, comment_id, "smuggled text")

    assert response.status_code == 404
    assert response.json() == {"detail": "Comment not found"}

    # fp_b's comment is untouched
    entries = _get_comments(client, fp_b).json()
    assert _texts(entries) == ["belongs to b"]


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
@pytest.mark.parametrize("bad_text", ["", "   ", "x" * 4097])
def test_edit_comment_validation_is_400(
    db_session, client, test_app, create_alert, bad_text
):
    fp = _fingerprint("fp-edit-validation")
    _make_alert(create_alert, fp)
    created = _add_comment(client, fp, "valid text")
    comment_id = created.json()["id"]

    response = _edit_comment(client, fp, comment_id, bad_text)

    assert response.status_code == 400
    assert response.json() == {
        "detail": "Comment must be between 1 and 4096 characters"
    }

    # the comment kept its original text
    entries = _get_comments(client, fp).json()
    assert _texts(entries) == ["valid text"]


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_delete_unknown_comment_is_404(db_session, client, test_app, create_alert):
    fp = _fingerprint("fp-delete-ghost")
    _make_alert(create_alert, fp)

    response = _delete_comment(client, fp, uuid.uuid4())

    assert response.status_code == 404
    assert response.json() == {"detail": "Comment not found"}


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_delete_comment_of_other_fingerprint_is_404(
    db_session, client, test_app, create_alert
):
    fp_a = _fingerprint("fp-del-a")
    fp_b = _fingerprint("fp-del-b")
    _make_alert(create_alert, fp_a)
    _make_alert(create_alert, fp_b)

    created = _add_comment(client, fp_b, "belongs to b")
    comment_id = created.json()["id"]

    response = _delete_comment(client, fp_a, comment_id)

    assert response.status_code == 404
    assert response.json() == {"detail": "Comment not found"}
    assert _texts(_get_comments(client, fp_b).json()) == ["belongs to b"]


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_non_author_non_admin_cannot_edit_or_delete(
    db_session, client, test_app, create_alert
):
    """403 for a same-tenant user who is neither the author nor an admin.

    NO_AUTH cannot express this identity over HTTP (every request resolves
    to the single tenant admin), so the route functions are called directly
    with a crafted AuthenticatedEntity (noc role, different email)."""
    from keep.api.models.alert import AddAlertCommentRequestBody
    from keep.api.routes.alerts import delete_alert_comment, edit_alert_comment

    fp = _fingerprint("fp-forbidden")
    _make_alert(create_alert, fp)
    created = _add_comment(client, fp, "not yours")
    assert created.status_code == 201
    comment_id = uuid.UUID(created.json()["id"])

    intruder = AuthenticatedEntity(
        tenant_id=SINGLE_TENANT_UUID,
        email="colleague@keephq",
        role="noc",  # authenticated, has read:alert, but not admin
    )

    expected_detail = "Only the comment author or an admin can modify this comment"

    with pytest.raises(HTTPException) as exc:
        edit_alert_comment(
            fingerprint=fp,
            comment_id=comment_id,
            comment_request=AddAlertCommentRequestBody(comment="vandalized"),
            authenticated_entity=intruder,
            pusher_client=None,
            session=db_session,
        )
    assert exc.value.status_code == 403
    assert exc.value.detail == expected_detail

    with pytest.raises(HTTPException) as exc:
        delete_alert_comment(
            fingerprint=fp,
            comment_id=comment_id,
            authenticated_entity=intruder,
            pusher_client=None,
            session=db_session,
        )
    assert exc.value.status_code == 403
    assert exc.value.detail == expected_detail

    # the comment survived both attempts unchanged, no edit/delete echo
    entries = _get_comments(client, fp).json()
    assert _texts(entries) == ["not yours"]
    assert entries[0]["edited"] is False
    assert _comment_audit_rows(db_session, fp, COMMENT_EDIT_ACTION) == []
    assert _comment_audit_rows(db_session, fp, UNCOMMENT_ACTION) == []


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_admin_can_edit_someone_elses_comment(
    db_session, client, test_app, create_alert
):
    """An admin with a different email edits another user's comment over
    HTTP (crafted NO_AUTH bearer token: arbitrary user_id, admin role)."""
    fp = _fingerprint("fp-edit-admin")
    _make_alert(create_alert, fp)
    created = _add_comment(client, fp, "someone wrote this")
    assert created.status_code == 201
    author = created.json()["user_id"]
    comment_id = created.json()["id"]

    response = _edit_comment(
        client,
        fp,
        comment_id,
        "admin rephrased this",
        headers=_admin_bearer("other-admin@keephq"),
    )

    assert response.status_code == 200
    body = response.json()
    assert body["comment"] == "admin rephrased this"
    assert body["edited"] is True
    assert body["edited_at"] is not None

    entries = _get_comments(client, fp).json()
    assert _texts(entries) == ["admin rephrased this"]

    echo = _comment_audit_rows(db_session, fp, COMMENT_EDIT_ACTION)
    assert len(echo) == 1
    assert echo[0].description == (
        "Comment edited by other-admin@keephq - admin rephrased this"
    )
    # the author of the original comment is unchanged on the row
    assert entries[0]["user_id"] == author


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_admin_can_delete_someone_elses_comment(
    db_session, client, test_app, create_alert
):
    fp = _fingerprint("fp-delete-admin")
    _make_alert(create_alert, fp)
    created = _add_comment(client, fp, "someone wrote this")
    assert created.status_code == 201
    comment_id = created.json()["id"]

    response = _delete_comment(
        client,
        fp,
        comment_id,
        headers=_admin_bearer("other-admin@keephq"),
    )

    assert response.status_code == 204
    assert _get_comments(client, fp).json() == []

    echo = _comment_audit_rows(db_session, fp, UNCOMMENT_ACTION)
    assert len(echo) == 1
    assert echo[0].description == "Comment deleted by other-admin@keephq"


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_edited_marker_lifecycle(db_session, client, test_app, create_alert):
    """edited=false right after POST, edited=true after the first PATCH."""
    fp = _fingerprint("fp-marker")
    _make_alert(create_alert, fp)

    created = _add_comment(client, fp, "fresh comment")
    assert created.status_code == 201
    body = created.json()
    assert body["edited"] is False
    assert body["edited_at"] is None

    comment_id = body["id"]
    edited = _edit_comment(client, fp, comment_id, "revised comment")
    assert edited.status_code == 200
    edited_body = edited.json()
    assert edited_body["edited"] is True
    assert edited_body["edited_at"] is not None
    assert edited_body["comment"] == "revised comment"

    # the marker is stable in the thread afterwards
    entries = _get_comments(client, fp).json()
    assert len(entries) == 1
    assert entries[0]["edited"] is True
    assert entries[0]["edited_at"] is not None


class _FailingPusher:
    """Pusher stand-in whose trigger always raises (realtime outage)."""

    def trigger(self, *args, **kwargs):
        raise RuntimeError("pusher is down")


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_pusher_failure_does_not_fail_comment_crud(
    db_session, client, test_app, create_alert
):
    """A realtime (Pusher) outage must not turn a committed change into a 500.

    Regression for the audit finding: trigger() used to run unguarded right
    after session.commit(), so a Pusher exception surfaced as HTTP 500 and a
    client retry created a duplicate comment."""
    from keep.api.core.dependencies import get_pusher_client

    fp = _fingerprint("fp-pusher-down")
    _make_alert(create_alert, fp)
    test_app.dependency_overrides[get_pusher_client] = lambda: _FailingPusher()
    try:
        created = _add_comment(client, fp, "posted during outage")
        assert created.status_code == 201

        comment_id = created.json()["id"]
        edited = _edit_comment(client, fp, comment_id, "edited during outage")
        assert edited.status_code == 200

        deleted = _delete_comment(client, fp, comment_id)
        assert deleted.status_code == 204
    finally:
        test_app.dependency_overrides.pop(get_pusher_client, None)

    # every mutation landed exactly once despite the realtime outage
    assert _get_comments(client, fp).json() == []


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_fingerprint_with_slashes_is_supported(
    db_session, client, test_app, create_alert
):
    """Fingerprints containing "/" must work on the real backend routes.

    Regression for the audit finding: the routes declared a plain
    "{fingerprint}" path parameter, so ASGI servers decode "%2F" back to "/"
    and the route stopped matching (404). The UI test only asserted on the
    mock URL, never on backend routing."""
    fp = "ns/app-with/slashes"
    _make_alert(create_alert, fp)

    created = _add_comment(client, fp, "comment on a slashed fingerprint")
    assert created.status_code == 201
    comment_id = created.json()["id"]

    entries = _get_comments(client, fp).json()
    assert _texts(entries) == ["comment on a slashed fingerprint"]

    edited = _edit_comment(client, fp, comment_id, "edited")
    assert edited.status_code == 200

    deleted = _delete_comment(client, fp, comment_id)
    assert deleted.status_code == 204
    assert _get_comments(client, fp).json() == []

    # a different fingerprint that merely extends the path is distinct
    other = fp + "/more"
    _make_alert(create_alert, other)
    assert _add_comment(client, other, "other thread").status_code == 201
    assert _get_comments(client, fp).json() == []


def _delete_concurrently(comment_id):
    """Delete the comment row through a separate session, as another
    request would between our lookup and our write."""
    import keep.api.core.db as keep_db
    from sqlalchemy import delete as sa_delete
    from sqlmodel import Session

    with Session(keep_db.engine) as other_session:
        other_session.execute(
            sa_delete(AlertComment).where(AlertComment.id == comment_id)
        )
        other_session.commit()


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_patch_after_concurrent_delete_returns_404(
    db_session, client, test_app, create_alert, monkeypatch
):
    """PATCH of a comment deleted between lookup and write must 404, not 500.

    Regression for the audit finding: the comment used to be loaded through a
    separate session, so a concurrent DELETE made the later UPDATE match 0
    rows and SQLAlchemy raised StaleDataError to the client."""
    from keep.api.routes import alerts as alerts_routes

    fp = _fingerprint("fp-race-patch")
    _make_alert(create_alert, fp)
    created = _add_comment(client, fp, "doomed to race")
    comment_id = uuid.UUID(created.json()["id"])

    real_lookup = alerts_routes.get_alert_comment_by_id

    def lookup_then_delete(tenant_id, cid, session=None):
        instance = real_lookup(tenant_id, cid, session=session)
        _delete_concurrently(cid)
        return instance

    monkeypatch.setattr(alerts_routes, "get_alert_comment_by_id", lookup_then_delete)

    response = _edit_comment(client, fp, str(comment_id), "lost edit")
    assert response.status_code == 404
    assert _get_comments(client, fp).json() == []
    # the rolled-back transaction left no edit echo behind
    assert _comment_audit_rows(db_session, fp, COMMENT_EDIT_ACTION) == []


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_delete_after_concurrent_delete_returns_404(
    db_session, client, test_app, create_alert, monkeypatch
):
    """DELETE racing another DELETE must 404, not 500 (StaleDataError)."""
    from keep.api.routes import alerts as alerts_routes

    fp = _fingerprint("fp-race-delete")
    _make_alert(create_alert, fp)
    created = _add_comment(client, fp, "deleted twice")
    comment_id = uuid.UUID(created.json()["id"])

    real_lookup = alerts_routes.get_alert_comment_by_id

    def lookup_then_delete(tenant_id, cid, session=None):
        instance = real_lookup(tenant_id, cid, session=session)
        _delete_concurrently(cid)
        return instance

    monkeypatch.setattr(alerts_routes, "get_alert_comment_by_id", lookup_then_delete)

    response = _delete_comment(client, fp, str(comment_id))
    assert response.status_code == 404
    assert _get_comments(client, fp).json() == []


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_repeated_delete_returns_404(db_session, client, test_app, create_alert):
    """Deleting an already deleted comment returns 404 (not 500)."""
    fp = _fingerprint("fp-double-delete")
    _make_alert(create_alert, fp)
    created = _add_comment(client, fp, "delete me twice")
    comment_id = created.json()["id"]

    assert _delete_comment(client, fp, comment_id).status_code == 204
    assert _delete_comment(client, fp, comment_id).status_code == 404


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_comment_audit_echoes_carry_comment_id(
    db_session, client, test_app, create_alert
):
    """COMMENT/COMMENT_EDIT/UNCOMMENT echoes are attributable to their
    comment via comment_id (audit history per comment, not per alert)."""
    fp = _fingerprint("fp-echo-id")
    _make_alert(create_alert, fp)
    created = _add_comment(client, fp, "echo id check")
    comment_id = uuid.UUID(created.json()["id"])

    _edit_comment(client, fp, str(comment_id), "edited echo")
    _delete_comment(client, fp, str(comment_id))

    for action in (COMMENT_ACTION, COMMENT_EDIT_ACTION, UNCOMMENT_ACTION):
        rows = _comment_audit_rows(db_session, fp, action)
        assert len(rows) == 1
        assert rows[0].comment_id == comment_id


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_deleted_comment_text_is_not_retained(
    db_session, client, test_app, create_alert
):
    """After deletion the comment text must not survive anywhere in the DB.

    Retention rule: while the comment is alive its text lives in the row and
    in the audit echoes; on DELETE the echoes are masked and only the
    UNCOMMENT event (no text) remains."""
    fp = _fingerprint("fp-retention")
    _make_alert(create_alert, fp)
    created = _add_comment(client, fp, "secret-squirrel-text")
    comment_id = str(created.json()["id"])

    _edit_comment(client, fp, comment_id, "secret-squirrel-text-v2")
    assert _delete_comment(client, fp, comment_id).status_code == 204

    echoes = (
        db_session.query(AlertAudit).filter(AlertAudit.fingerprint == fp).all()
    )
    for row in echoes:
        assert "secret-squirrel-text" not in (row.description or "")
    comment_echo = next(r for r in echoes if r.action == COMMENT_ACTION)
    edit_echo = next(r for r in echoes if r.action == COMMENT_EDIT_ACTION)
    assert comment_echo.description == ""
    assert edit_echo.description == ""

    assert (
        db_session.query(AlertComment)
        .filter(AlertComment.id == uuid.UUID(comment_id))
        .first()
        is None
    )


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_get_comments_supports_desc_order(db_session, client, test_app, create_alert):
    """order=desc returns the newest page first so the UI can load the tail
    of a long thread; offset then pages towards older entries."""
    fp = _fingerprint("fp-desc")
    _make_alert(create_alert, fp)
    for i in range(5):
        assert _add_comment(client, fp, f"comment {i}").status_code == 201

    newest_first = client.get(
        f"/alerts/{fp}/comments?limit=3&order=desc", headers=AUTH
    ).json()
    assert [c["comment"] for c in newest_first] == [
        "comment 4",
        "comment 3",
        "comment 2",
    ]

    older_page = client.get(
        f"/alerts/{fp}/comments?limit=3&order=desc&offset=3", headers=AUTH
    ).json()
    assert [c["comment"] for c in older_page] == ["comment 1", "comment 0"]

    # default stays ascending
    ascending = client.get(f"/alerts/{fp}/comments?limit=3", headers=AUTH).json()
    assert [c["comment"] for c in ascending] == ["comment 0", "comment 1", "comment 2"]
