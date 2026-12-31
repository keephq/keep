import uuid

from keep.api.models.alert import AlertSeverity, AlertStatus
from keep.providers.prometheus_provider.prometheus_provider import PrometheusProvider


def _prometheus_event(*alerts):
    return {"version": "4", "status": "firing", "alerts": list(alerts)}


def _base_alert(**extra):
    alert = {
        "status": "firing",
        "labels": {"alertname": "IdField", "severity": "warning"},
        "annotations": {"summary": "with id"},
        "startsAt": "2026-12-30T10:00:00Z",
        "endsAt": "0001-01-01T00:00:00Z",
        "fingerprint": "0123456789abcdef",
    }
    alert.update(extra)
    return alert


def test_format_alert_stores_normal_alert_and_alert_with_top_level_id():
    event = _prometheus_event(
        _base_alert(),
        _base_alert(id="11111111-1111-1111-1111-111111111111"),
    )

    alerts = PrometheusProvider._format_alert(event)

    assert len(alerts) == 2
    assert alerts[0].id == "IdField"
    assert alerts[0].name == "IdField"
    assert alerts[1].id == "11111111-1111-1111-1111-111111111111"
    assert alerts[1].name == "11111111-1111-1111-1111-111111111111"


def test_format_alert_generates_uuid_for_non_empty_invalid_id():
    alerts = PrometheusProvider._format_alert(
        _prometheus_event(_base_alert(id="not-a-uuid"))
    )

    assert len(alerts) == 1
    assert alerts[0].id != "not-a-uuid"
    assert uuid.UUID(alerts[0].id)


def test_format_alert_does_not_collide_with_explicit_dto_fields():
    event = _prometheus_event(
        _base_alert(
            id="11111111-1111-1111-1111-111111111111",
            name="Incoming name",
            description="Incoming description",
            status="resolved",
            service="payments",
            lastReceived="2020-01-01T00:00:00Z",
            environment="production",
            severity="critical",
            source=["incoming-source"],
            payload={"nested": True},
        )
    )

    alerts = PrometheusProvider._format_alert(event)

    assert len(alerts) == 1
    alert = alerts[0]
    assert alert.id == "11111111-1111-1111-1111-111111111111"
    assert alert.name == "11111111-1111-1111-1111-111111111111"
    assert alert.description == "with id"
    assert alert.status == AlertStatus.RESOLVED.value
    assert alert.service is None
    assert alert.environment == "unknown"
    assert alert.severity == AlertSeverity.WARNING.value
    assert alert.source == ["prometheus"]
    assert alert.fingerprint == "0123456789abcdef"


def test_format_alert_state_takes_precedence_and_status_is_popped():
    event = _prometheus_event(_base_alert(state="firing", status="resolved"))

    alerts = PrometheusProvider._format_alert(event)

    assert len(alerts) == 1
    assert alerts[0].status == AlertStatus.FIRING.value
    assert "status" not in alerts[0].payload
    assert "state" not in alerts[0].payload


def test_format_alert_keeps_non_colliding_extra_fields():
    alerts = PrometheusProvider._format_alert(
        _prometheus_event(_base_alert(value="42", customKey="v"))
    )

    assert len(alerts) == 1
    assert alerts[0].value == "42"
    assert alerts[0].customKey == "v"
    assert alerts[0].payload["value"] == "42"
    assert alerts[0].payload["customKey"] == "v"
