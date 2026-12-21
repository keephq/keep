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
