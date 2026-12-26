"""Routes read request.state.trace_id, so it must be set with or without OTel."""

import re
from unittest.mock import AsyncMock, MagicMock

import pytest

from tests.fixtures.client import client, test_app  # noqa: F401

HEADERS = {"x-api-key": "some-api-key"}
ALERT = {
    "name": "test alert",
    "status": "firing",
    "severity": "high",
    "fingerprint": "fp-1",
    "source": ["synthetic"],
}
PAGERDUTY_INCIDENT = {
    "event": {"data": {"id": "PD-1", "title": "test incident", "status": "triggered"}}
}

with_and_without_otel = pytest.mark.parametrize(
    "test_app",
    [
        {"AUTH_TYPE": "NOAUTH", "KEEP_OTEL_ENABLED": "true"},
        {"AUTH_TYPE": "NOAUTH", "KEEP_OTEL_ENABLED": "false"},
    ],
    indirect=True,
    ids=["otel-enabled", "otel-disabled"],
)


def _assert_valid_trace_id(trace_id):
    assert re.fullmatch(r"[0-9a-f]{32}", trace_id)
    # All zeros is OpenTelemetry's "no active span" value
    assert trace_id != "0" * 32


@with_and_without_otel
@pytest.mark.parametrize(
    "method, path, body, consumer, trace_id_index, expected_status",
    [
        ("POST", "/alerts/event", ALERT, "alerts.create_process_event_task", 5, 202),
        (
            "POST",
            "/alerts/event/grafana",
            {},
            "alerts.create_process_event_task",
            5,
            202,
        ),
        (
            "POST",
            "/alerts/query",
            {"limit": 5, "offset": 0},
            "alerts.pull_data_from_providers",
            1,
            200,
        ),
        (
            "GET",
            "/preset/feed/alerts",
            None,
            "preset.pull_data_from_providers",
            1,
            200,
        ),
        (
            "POST",
            "/incidents/event/pagerduty",
            PAGERDUTY_INCIDENT,
            "incidents.process_incident",
            5,
            202,
        ),
    ],
)
def test_routes_receive_trace_id(
    db_session,
    client,  # noqa: F811
    monkeypatch,
    method,
    path,
    body,
    consumer,
    trace_id_index,
    expected_status,
):
    consumer_mock = MagicMock(return_value="task-name")
    monkeypatch.setattr(f"keep.api.routes.{consumer}", consumer_mock)

    response = client.request(method, path, json=body, headers=HEADERS)

    assert response.status_code == expected_status
    consumer_mock.assert_called_once()
    _assert_valid_trace_id(consumer_mock.call_args.args[trace_id_index])


@with_and_without_otel
def test_redis_job_receives_trace_id(db_session, client, monkeypatch):  # noqa: F811
    redis = MagicMock()
    redis.enqueue_job = AsyncMock(return_value=MagicMock(job_id="job-1"))
    monkeypatch.setattr("keep.api.routes.alerts.REDIS", True)
    monkeypatch.setattr(
        "keep.api.routes.alerts.get_pool", AsyncMock(return_value=redis)
    )

    response = client.post("/alerts/event", json=ALERT, headers=HEADERS)

    assert response.status_code == 202
    redis.enqueue_job.assert_awaited_once()
    _assert_valid_trace_id(redis.enqueue_job.await_args.args[6])


@pytest.mark.parametrize(
    "test_app",
    [{"AUTH_TYPE": "NOAUTH", "KEEP_OTEL_ENABLED": "false"}],
    indirect=True,
)
def test_trace_id_is_unique_per_request(db_session, client, monkeypatch):  # noqa: F811
    consumer_mock = MagicMock(return_value="task-name")
    monkeypatch.setattr(
        "keep.api.routes.alerts.create_process_event_task", consumer_mock
    )

    for _ in range(2):
        client.post("/alerts/event", json=ALERT, headers=HEADERS)

    first, second = (call.args[5] for call in consumer_mock.call_args_list)
    assert first != second
