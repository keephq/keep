from datetime import datetime
from unittest.mock import Mock
from uuid import uuid4

import pytest
from sqlmodel import select

from keep.api.core.dependencies import SINGLE_TENANT_UUID
from keep.api.models.db.alert import Alert, AlertAudit, LastAlert
from keep.api.tasks import process_event_task as task


# 测试目的：覆盖乱序、同时间戳和无效时间的交付。预期结果：当前状态与下游次数一致。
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


# 测试目的：验证不可重试的发布失败。预期结果：告警和指针均回滚，无工作流。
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


def _deliver(keys, status="firing", day=2, name="Demo"):
    return task.process_event(
        {},
        SINGLE_TENANT_UUID,
        "grafana",
        None,
        None,
        None,
        None,
        {
            "title": name,
            "status": status,
            "alerts": [
                {
                    "status": status,
                    "fingerprint": key,
                    "labels": {"alertname": name},
                    "startsAt": "2026-01-01T00:00:00Z",
                }
                for key in keys
            ],
        },
        notify_client=False,
        timestamp_forced=datetime(2026, 1, day),
    )


# 测试目的：模拟 Worker 时钟回退。预期结果：同轮恢复仍生效，旧 firing 无法重开。
def test_clock_skew(db_session, monkeypatch):
    monkeypatch.setattr(task.WorkflowManager, "get_instance", Mock())
    key = uuid4().hex
    _deliver([key])
    _deliver([key], "resolved", day=1)
    _deliver([key], day=3)
    last = db_session.get(LastAlert, (SINGLE_TENANT_UUID, key))
    assert db_session.get(Alert, last.alert_id).event["status"] == "resolved"


# 测试目的：模拟批次中间发生死锁。预期结果：仅重试失败事件，三条均入库且只分发一次。
def test_batch_deadlock(db_session, monkeypatch):
    from sqlalchemy import event
    from sqlalchemy.exc import OperationalError

    manager = Mock()
    monkeypatch.setattr(task.WorkflowManager, "get_instance", lambda: manager)
    keys = [uuid4().hex for _ in range(3)]
    attempts = []

    def deadlock_once(mapper, connection, target):
        attempts.append(target.fingerprint)
        if len(attempts) == 2:
            raise OperationalError("insert", {}, RuntimeError(1213, "Deadlock found"))

    event.listen(LastAlert, "before_insert", deadlock_once)
    try:
        _deliver(keys)
    finally:
        event.remove(LastAlert, "before_insert", deadlock_once)
    assert attempts == [keys[0], keys[1], keys[1], keys[2]]
    assert sorted(db_session.exec(select(Alert.fingerprint)).all()) == sorted(keys)
    assert sum(len(c.args[1]) for c in manager.insert_events.call_args_list) == 3


# 测试目的：旧的一次性字段与新提取结果同名。预期结果：保留新值，过期通知也不能覆盖它。
def test_disposable_extraction(db_session, monkeypatch):
    from keep.api.models.db.alert import AlertEnrichment
    from keep.api.models.db.extraction import ExtractionRule

    monkeypatch.setattr(task.WorkflowManager, "get_instance", Mock())
    key = uuid4().hex
    db_session.add(
        AlertEnrichment(
            tenant_id=SINGLE_TENANT_UUID,
            alert_fingerprint=key,
            enrichments={"team": "old", "disposable_team": {"value": "old"}},
        )
    )
    db_session.add(
        ExtractionRule(
            tenant_id=SINGLE_TENANT_UUID,
            name="team",
            attribute="name",
            regex="(?P<team>.+)",
        )
    )
    db_session.commit()
    _deliver([key], "resolved")
    row = db_session.exec(
        select(AlertEnrichment).where(AlertEnrichment.alert_fingerprint == key)
    ).one()
    assert row.enrichments == {"team": "Demo"}
    _deliver([key], name="Late")
    db_session.refresh(row)
    assert row.enrichments == {"team": "Demo"}


# 测试目的：MySQL 事务先建立旧快照，再读取另一连接发布的告警。预期结果：锁定读取可见最新恢复状态。
@pytest.mark.parametrize("db_session", [{"db": "mysql"}], indirect=True)
def test_mysql_current_read(db_session, monkeypatch):
    from sqlmodel import Session

    monkeypatch.setattr(task.WorkflowManager, "get_instance", Mock())
    key = uuid4().hex
    with Session(db_session.get_bind()) as reader:
        assert task.get_started_at_for_alerts(SINGLE_TENANT_UUID, [key], reader) == {}
        _deliver([key], "resolved")
        current = task.lock_current_alert(reader, SINGLE_TENANT_UUID, key)
        assert current is not None
        assert current.event["status"] == "resolved"


# 测试目的：强制两个事务同时首次投递，触发 InnoDB 间隙锁竞争。预期结果：失败方重试后同轮恢复胜出。
@pytest.mark.parametrize("db_session", [{"db": "mysql"}], indirect=True)
def test_mysql_concurrent_first_delivery(db_session, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    monkeypatch.setattr(task.WorkflowManager, "get_instance", Mock())
    key = uuid4().hex
    errors = Mock()
    monkeypatch.setattr(task, "__save_error_alerts", errors)
    barrier = Barrier(2, timeout=10)
    lock = task.lock_current_alert
    reads = []

    def synchronize(session, tenant_id, fingerprint):
        current = lock(session, tenant_id, fingerprint)
        reads.append(current)
        if current is None:
            barrier.wait()
        return current

    monkeypatch.setattr(task, "lock_current_alert", synchronize)
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda status: _deliver([key], status), ["firing", "resolved"]))
    errors.assert_not_called()
    assert len(reads) >= 3
    with db_session.begin():
        last = db_session.get(LastAlert, (SINGLE_TENANT_UUID, key))
        assert db_session.get(Alert, last.alert_id).event["status"] == "resolved"
