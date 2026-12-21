"""Regression tests for DB session scoping in process_event."""

from unittest.mock import MagicMock

import pytest
from arq import Retry

from keep.api.tasks import process_event_task


class _FakeSession:
    def __init__(self):
        self.closed = False

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.closed = True

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        self.closed = True


class _DummyEnrichmentsBl:
    def __init__(self, *args, **kwargs):
        pass

    def run_extraction_rules(self, event, pre=False):
        return event


def test_process_event_retries_with_linear_backoff(monkeypatch):
    monkeypatch.setattr(process_event_task, "EnrichmentsBl", _DummyEnrichmentsBl)
    monkeypatch.setattr(
        process_event_task, "get_session_sync", lambda: _FakeSession()
    )
    monkeypatch.setattr(
        process_event_task,
        "__internal_prepartion",
        MagicMock(side_effect=RuntimeError("boom")),
    )
    monkeypatch.setattr(
        process_event_task, "__save_error_alerts", MagicMock()
    )

    class _DummyProvider:
        @staticmethod
        def apply_custom_deduplication_rule(event, **kwargs):
            return event

    monkeypatch.setattr(
        process_event_task.ProvidersFactory,
        "get_provider_class",
        lambda provider_type: _DummyProvider,
    )

    from keep.api.models.alert import AlertDto

    event = AlertDto(
        id="1",
        name="x",
        status="firing",
        severity="warning",
        lastReceived="2026-12-21T00:00:00Z",
        fingerprint="fp",
    )
    job_try = 2
    with pytest.raises(Retry) as exc_info:
        process_event_task.process_event(
            ctx={"job_try": job_try},
            tenant_id="tenant",
            provider_type=None,
            provider_id=None,
            fingerprint=None,
            api_key_name=None,
            trace_id=None,
            event=event,
            notify_client=False,
        )
    assert (
        exc_info.value.defer_score
        == job_try * process_event_task.TIMES_TO_RETRY_JOB * 1000
    )


def test_no_session_held_during_provider_formatting(monkeypatch):
    sessions = []

    def fake_get_session():
        session = _FakeSession()
        sessions.append(session)
        return session

    seen = {}

    class _DummyProvider:
        @staticmethod
        def format_alert(**kwargs):
            seen["all_closed"] = all(s.closed for s in sessions)
            raise RuntimeError("stop")

    monkeypatch.setattr(process_event_task, "EnrichmentsBl", _DummyEnrichmentsBl)
    monkeypatch.setattr(process_event_task, "get_session_sync", fake_get_session)
    monkeypatch.setattr(
        process_event_task, "__save_error_alerts", MagicMock()
    )
    monkeypatch.setattr(
        process_event_task.ProvidersFactory,
        "get_provider_class",
        lambda provider_type: _DummyProvider,
    )

    process_event_task.process_event(
        ctx={},
        tenant_id="tenant",
        provider_type="prometheus",
        provider_id=None,
        fingerprint=None,
        api_key_name=None,
        trace_id=None,
        event={"name": "x"},
        notify_client=False,
    )

    assert sessions
    assert seen["all_closed"] is True


def test_save_error_alerts_handles_session_creation_failure(monkeypatch):
    def boom():
        raise RuntimeError("pool exhausted")

    monkeypatch.setattr(process_event_task, "get_session_sync", boom)
    process_event_task.__save_error_alerts("tenant", "prometheus", [{"a": 1}], "err")


def test_process_event_persists_alert_end_to_end(db_session, monkeypatch):
    from datetime import datetime, timezone

    from keep.api.core.dependencies import SINGLE_TENANT_UUID
    from keep.api.models.alert import AlertDto
    from keep.api.models.db.alert import Alert

    class _WorkflowManager:
        @staticmethod
        def get_instance():
            return _WorkflowManager()

        def insert_events(self, *args, **kwargs):
            pass

    monkeypatch.setattr(process_event_task, "WorkflowManager", _WorkflowManager)

    event = AlertDto(
        id="1",
        name="x",
        status="firing",
        severity="warning",
        lastReceived=datetime.now(tz=timezone.utc).isoformat(),
        fingerprint="fp-e2e",
    )
    process_event_task.process_event(
        ctx={"job_try": 1},
        tenant_id=SINGLE_TENANT_UUID,
        provider_type="prometheus",
        provider_id="prov1",
        fingerprint=None,
        api_key_name=None,
        trace_id=None,
        event=event,
        notify_client=False,
    )

    assert (
        db_session.query(Alert).filter(Alert.fingerprint == "fp-e2e").count() == 1
    )


def test_batch_mapping_preserves_concurrent_enrichment_update(db_session, monkeypatch):
    from datetime import datetime, timezone

    from sqlalchemy import update
    from sqlmodel import Session, select

    import keep.api.core.db as db_module
    from keep.api.bl.enrichments_bl import EnrichmentsBl
    from keep.api.core.dependencies import SINGLE_TENANT_UUID
    from keep.api.core.db import get_session_sync
    from keep.api.models.alert import AlertDto
    from keep.api.models.db.alert import AlertEnrichment
    from keep.api.models.db.mapping import MappingRule

    tenant_id = SINGLE_TENANT_UUID
    fingerprint = "fp-concurrent-dismiss"
    db_session.add(
        MappingRule(
            tenant_id=tenant_id,
            priority=1,
            name="team mapping",
            type="csv",
            matchers=[["name"]],
            rows=[{"name": "x", "team": "oncall"}],
        )
    )
    db_session.commit()

    orig_check = EnrichmentsBl.check_if_match_and_enrich
    calls = {"n": 0}
    expire_states = []

    def check_with_external_update(self, alert, rule):
        expire_states.append(self.db_session.expire_on_commit)
        result = orig_check(self, alert, rule)
        calls["n"] += 1
        if calls["n"] == 1:
            # Another session dismisses the alert between the two events.
            with Session(db_module.engine) as other_session:
                other_session.execute(
                    update(AlertEnrichment)
                    .where(AlertEnrichment.alert_fingerprint == fingerprint)
                    .values(enrichments={"dismissed": True})
                )
                other_session.commit()
        return result

    monkeypatch.setattr(
        EnrichmentsBl, "check_if_match_and_enrich", check_with_external_update
    )

    def make_event(alert_id):
        event = AlertDto(
            id=alert_id,
            name="x",
            status="firing",
            severity="warning",
            lastReceived=datetime.now(tz=timezone.utc).isoformat(),
            fingerprint=fingerprint,
        )
        event.alert_hash = f"hash-{alert_id}"
        return event

    with get_session_sync() as session:
        process_event_task.__save_to_db(
            tenant_id,
            "prometheus",
            session,
            raw_events=[],
            formatted_events=[make_event("1"), make_event("2")],
            deduplicated_events=[],
        )

    db_session.expire_all()
    enrichment = db_session.exec(
        select(AlertEnrichment).where(
            AlertEnrichment.alert_fingerprint == fingerprint
        )
    ).first()
    assert expire_states == [True, True]
    assert enrichment is not None
    assert enrichment.enrichments.get("dismissed") is True
    assert enrichment.enrichments.get("team") == "oncall"


def test_raw_alert_not_duplicated_after_failed_attempt(db_session, monkeypatch):
    from datetime import datetime, timezone

    from keep.api.core.dependencies import SINGLE_TENANT_UUID
    from keep.api.models.alert import AlertDto
    from keep.api.models.db.alert import AlertRaw

    class _WorkflowManager:
        @staticmethod
        def get_instance():
            return _WorkflowManager()

        def insert_events(self, *args, **kwargs):
            pass

    monkeypatch.setattr(process_event_task, "WorkflowManager", _WorkflowManager)
    monkeypatch.setattr(process_event_task, "KEEP_STORE_RAW_ALERTS", True)

    original_get_alerts = process_event_task.get_alerts_by_fingerprint
    calls = {"n": 0}

    def flaky_get_alerts(*args, **kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("transient db failure")
        return original_get_alerts(*args, **kwargs)

    monkeypatch.setattr(
        process_event_task, "get_alerts_by_fingerprint", flaky_get_alerts
    )

    def make_event():
        return AlertDto(
            id="1",
            name="x",
            status="firing",
            severity="warning",
            lastReceived=datetime.now(tz=timezone.utc).isoformat(),
            fingerprint="fp-raw-retry",
        )

    with pytest.raises(Retry):
        process_event_task.process_event(
            ctx={"job_try": 1},
            tenant_id=SINGLE_TENANT_UUID,
            provider_type="prometheus",
            provider_id="prov1",
            fingerprint=None,
            api_key_name=None,
            trace_id=None,
            event=make_event(),
            notify_client=False,
        )

    process_event_task.process_event(
        ctx={"job_try": 2},
        tenant_id=SINGLE_TENANT_UUID,
        provider_type="prometheus",
        provider_id="prov1",
        fingerprint=None,
        api_key_name=None,
        trace_id=None,
        event=make_event(),
        notify_client=False,
    )

    db_session.expire_all()
    non_error_raw = (
        db_session.query(AlertRaw)
        .filter(AlertRaw.tenant_id == SINGLE_TENANT_UUID)
        .filter(AlertRaw.error == False)  # noqa: E712
        .count()
    )
    assert non_error_raw == 1


def test_raw_alert_write_failure_does_not_skip_workflows(db_session, monkeypatch):
    from datetime import datetime, timezone

    from sqlmodel import Session

    from keep.api.core.dependencies import SINGLE_TENANT_UUID
    from keep.api.models.alert import AlertDto
    from keep.api.models.db.alert import Alert, AlertRaw

    inserted_events = []

    class _WorkflowManager:
        @staticmethod
        def get_instance():
            return _WorkflowManager()

        def insert_events(self, tenant_id, events):
            inserted_events.extend(events)

    monkeypatch.setattr(process_event_task, "WorkflowManager", _WorkflowManager)
    monkeypatch.setattr(process_event_task, "KEEP_STORE_RAW_ALERTS", True)

    original_commit = Session.commit
    failure = {"raised": False}

    def failing_raw_commit(self):
        if not failure["raised"] and any(
            isinstance(obj, AlertRaw) for obj in self.new
        ):
            failure["raised"] = True
            raise RuntimeError("raw alert write failed")
        return original_commit(self)

    monkeypatch.setattr(Session, "commit", failing_raw_commit)

    event = AlertDto(
        id="1",
        name="x",
        status="firing",
        severity="warning",
        lastReceived=datetime.now(tz=timezone.utc).isoformat(),
        fingerprint="fp-raw-write-failure",
    )
    process_event_task.process_event(
        ctx={"job_try": 1},
        tenant_id=SINGLE_TENANT_UUID,
        provider_type="prometheus",
        provider_id="prov1",
        fingerprint=None,
        api_key_name=None,
        trace_id=None,
        event=event,
        notify_client=False,
    )

    assert failure["raised"] is True
    assert [e.fingerprint for e in inserted_events] == ["fp-raw-write-failure"]
    db_session.expire_all()
    assert (
        db_session.query(Alert)
        .filter(Alert.fingerprint == "fp-raw-write-failure")
        .count()
        == 1
    )
    assert (
        db_session.query(AlertRaw)
        .filter(AlertRaw.tenant_id == SINGLE_TENANT_UUID)
        .filter(AlertRaw.error == False)  # noqa: E712
        .count()
        == 0
    )


def _make_pool_session(tmp_path):
    from sqlalchemy import create_engine
    from sqlalchemy.pool import QueuePool
    from sqlmodel import Session, SQLModel

    engine = create_engine(
        f"sqlite:///{tmp_path / 'pool.db'}",
        connect_args={"check_same_thread": False},
        poolclass=QueuePool,
        pool_size=1,
        max_overflow=0,
    )
    SQLModel.metadata.create_all(engine)
    return engine, Session(engine)


class _RecordingElastic:
    def __init__(self, engine):
        self.engine = engine
        self.checkedout_at_call = None

    def enrich_alert(self, *args, **kwargs):
        self.checkedout_at_call = self.engine.pool.checkedout()


def test_enrich_entity_releases_connection_before_es_call(tmp_path):
    from keep.api.bl.enrichments_bl import EnrichmentsBl
    from keep.api.models.action_type import ActionType
    from keep.api.models.db.alert import AlertEnrichment

    engine, session = _make_pool_session(tmp_path)
    try:
        session.add(
            AlertEnrichment(
                tenant_id="keep",
                alert_fingerprint="fp-es-dedup",
                enrichments={"initial": True},
            )
        )
        session.commit()

        bl = EnrichmentsBl("keep", db=session)
        elastic = _RecordingElastic(engine)
        bl.elastic_client = elastic
        bl.enrich_entity(
            fingerprint="fp-es-dedup",
            enrichments={"team": "oncall"},
            action_type=ActionType.GENERIC_ENRICH,
            action_callee="system",
            action_description="test",
        )

        assert elastic.checkedout_at_call == 0
        assert engine.pool.checkedout() == 0
    finally:
        session.close()
        engine.dispose()


def test_dispose_enrichments_releases_connection_before_es_call(tmp_path):
    from keep.api.bl.enrichments_bl import EnrichmentsBl
    from keep.api.models.db.alert import AlertEnrichment

    engine, session = _make_pool_session(tmp_path)
    try:
        session.add(
            AlertEnrichment(
                tenant_id="keep",
                alert_fingerprint="fp-es-dispose",
                enrichments={
                    "dismissed": True,
                    "disposable_dismissed": {"value": True, "timestamp": 1},
                },
            )
        )
        session.commit()

        bl = EnrichmentsBl("keep", db=session)
        elastic = _RecordingElastic(engine)
        bl.elastic_client = elastic
        bl.dispose_enrichments("fp-es-dispose")

        assert elastic.checkedout_at_call == 0
        assert engine.pool.checkedout() == 0
    finally:
        session.close()
        engine.dispose()


def test_enrich_entity_refreshes_stale_enrichment_with_shared_session(tmp_path):
    from sqlalchemy import update
    from sqlmodel import Session

    from keep.api.core.db import enrich_entity
    from keep.api.models.action_type import ActionType
    from keep.api.models.db.alert import AlertEnrichment

    engine, session = _make_pool_session(tmp_path)
    try:
        session.expire_on_commit = False
        enrich_entity(
            tenant_id="keep",
            fingerprint="fp-stale",
            enrichments={"team": "oncall"},
            action_type=ActionType.GENERIC_ENRICH,
            action_callee="system",
            action_description="first mapping",
            session=session,
        )

        with Session(engine) as other_session:
            other_session.execute(
                update(AlertEnrichment)
                .where(AlertEnrichment.alert_fingerprint == "fp-stale")
                .values(enrichments={"team": "oncall", "dismissed": True})
            )
            other_session.commit()

        enrich_entity(
            tenant_id="keep",
            fingerprint="fp-stale",
            enrichments={"region": "cn-shanghai"},
            action_type=ActionType.GENERIC_ENRICH,
            action_callee="system",
            action_description="second mapping",
            session=session,
        )

        session.expire_all()
        enrichment = (
            session.query(AlertEnrichment)
            .filter(AlertEnrichment.alert_fingerprint == "fp-stale")
            .one()
        )
        assert enrichment.enrichments["dismissed"] is True
        assert enrichment.enrichments["team"] == "oncall"
        assert enrichment.enrichments["region"] == "cn-shanghai"
    finally:
        session.close()
        engine.dispose()
