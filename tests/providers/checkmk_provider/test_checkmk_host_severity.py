import copy

import pytest

from keep.api.models.alert import AlertSeverity, AlertStatus
from keep.providers.checkmk_provider.alerts_mock import ALERTS
from keep.providers.checkmk_provider.checkmk_provider import CheckmkProvider


def _host_event(status, event, notification_type):
    # Mirrors host_notify in checkmk_provider/webhook-keep.py, which always
    # sends "severity": "OK" for host notifications.
    payload = copy.deepcopy(ALERTS)
    payload.update(
        status=status,
        event=event,
        notification_type=notification_type,
        severity="OK",
        what="HOST",
    )
    return payload


@pytest.mark.parametrize(
    "status,event,notification_type,expected_severity,expected_status",
    [
        ("DOWN", "UP -> DOWN", "PROBLEM", AlertSeverity.CRITICAL, AlertStatus.FIRING),
        ("UNREACH", "UP -> UNREACH", "PROBLEM", AlertSeverity.CRITICAL, AlertStatus.FIRING),
        ("UP", "DOWN -> UP", "RECOVERY", AlertSeverity.INFO, AlertStatus.RESOLVED),
    ],
)
def test_host_alert_severity_follows_host_state(
    status, event, notification_type, expected_severity, expected_status
):
    alert = CheckmkProvider._format_alert(
        _host_event(status, event, notification_type)
    )
    assert alert.status == expected_status.value
    assert alert.severity == expected_severity.value


def test_service_alert_severity_still_uses_service_state():
    payload = copy.deepcopy(ALERTS)
    payload.update(what="SERVICE", status="DOWN", severity="WARN", service="CPU load")
    alert = CheckmkProvider._format_alert(payload)
    assert alert.severity == AlertSeverity.WARNING.value
