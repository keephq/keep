from datetime import datetime
from unittest.mock import Mock
from uuid import uuid4

import pytest
from sqlmodel import select

from keep.api.core.dependencies import SINGLE_TENANT_UUID
from keep.api.models.db.alert import Alert, AlertAudit, LastAlert
from keep.api.tasks import process_event_task as task


@pytest.mark.parametrize(
    "steps, expected, accepted",
    [
        # A delayed firing must not reopen a resolved alert.
        ("rf", "resolved", 1),
        ("frf", "resolved", 2),
        # A new start wins even if the previous resolution arrives last.
        ("frn", "firing", 3),
        ("nr", "firing", 1),
        # Missing or invalid startsAt falls back to delivery order.
        ("rm", "firing", 2),
        ("ri", "firing", 2),
    ],
)
def test_webhook_ordering(db_session, monkeypatch, steps, expected, accepted):
    manager = Mock()
    monkeypatch.setattr(task.WorkflowManager, "get_instance", lambda: manager)
    rules = Mock(return_value=[])
    monkeypatch.setattr(task.RulesEngine, "run_rules", rules)
    monkeypatch.setattr(task, "KEEP_CORRELATION_ENABLED", True)
    monkeypatch.setattr(task, "KEEP_AUDIT_EVENTS_ENABLED", True)
    key = uuid4().hex
    for step in steps:
        status = "resolved" if step == "r" else "firing"
        item = {
            "status": status,
            "fingerprint": key,
            "labels": {"alertname": "Demo", "instance": key},
            "annotations": {},
            "endsAt": "2026-01-01T00:03:00Z" if step == "r" else "0001-01-01T00:00:00Z",
        }
        if step != "m":
            item["startsAt"] = {
                "n": "2026-01-01T00:05:00Z",
                "i": "invalid",
                "r": "2026-01-01T01:00:00+01:00",
            }.get(step, "2026-01-01T00:00:00Z")
        task.process_event(
            {},
            SINGLE_TENANT_UUID,
            "grafana",
            None,
            None,
            None,
            None,
            {"title": "Demo", "status": status, "alerts": [item]},
            notify_client=False,
            timestamp_forced=datetime(2026, 1, 2) if steps == "frn" else None,
        )

    last = db_session.get(LastAlert, (SINGLE_TENANT_UUID, key))
    current = db_session.get(Alert, last.alert_id)
    assert current.event["status"] == expected
    if steps == "frn":
        # All three writes share a timestamp, so startsAt breaks the tie.
        assert current.event["grafanaStartsAt"] == "2026-01-01T00:05:00Z"
    if steps in ("rf", "frf"):
        assert current.event["grafanaStartsAt"] == "2026-01-01T01:00:00+01:00"
        assert current.event["grafanaEndsAt"] == "2026-01-01T00:03:00Z"
        assert current.event["lastReceived"] != current.event["grafanaStartsAt"]
    assert (
        len(db_session.exec(select(Alert).where(Alert.fingerprint == key)).all())
        == accepted
    )
    assert sum(len(c.args[1]) for c in manager.insert_events.call_args_list) == accepted
    assert sum(len(c.args[0]) for c in rules.call_args_list) == accepted
    if accepted < len(steps):
        audits = db_session.exec(
            select(AlertAudit).where(AlertAudit.fingerprint == key)
        )
        assert any("stale Grafana" in entry.description for entry in audits)


def test_failed_publication_rolls_back_alert(db_session, monkeypatch):
    from sqlalchemy import event
    from sqlalchemy.exc import OperationalError

    manager = Mock()
    monkeypatch.setattr(task.WorkflowManager, "get_instance", lambda: manager)
    key = uuid4().hex

    attempted = []

    def fail_publication(*args):
        attempted.append(True)
        raise OperationalError("publish", {}, RuntimeError("test failure"))

    # A failed LastAlert insert must roll back the alert before workflows run.
    event.listen(LastAlert, "before_insert", fail_publication)
    try:
        task.process_event(
            {},
            SINGLE_TENANT_UUID,
            "grafana",
            None,
            None,
            None,
            None,
            {
                "title": "Demo",
                "status": "firing",
                "alerts": [
                    {
                        "status": "firing",
                        "fingerprint": key,
                        "labels": {"alertname": "Demo"},
                        "startsAt": "2026-01-01T00:00:00Z",
                    }
                ],
            },
            notify_client=False,
        )
    finally:
        event.remove(LastAlert, "before_insert", fail_publication)
    assert attempted == [True]
    assert db_session.get(LastAlert, (SINGLE_TENANT_UUID, key)) is None
    assert (
        db_session.exec(select(Alert).where(Alert.fingerprint == key)).first() is None
    )
    manager.insert_events.assert_not_called()
