import pytest

from keep.api.models.alert import AlertStatus
from keep.providers.zabbix_provider.zabbix_provider import ZabbixProvider


def _payload(update_action):
    # Same parameter names that ZabbixProvider.setup_webhook registers.
    return {
        "id": "6245",
        "triggerId": "23412",
        "lastReceived": "2024.12.19 10:15:00",
        "name": "High CPU utilization",
        "service": "web-01",
        "severity": "High",
        "status": "PROBLEM",
        "tags": '[{"tag":"environment","value":"prod"}]',
        "url": "https://zabbix.example.com",
        "update_action": update_action,
    }


@pytest.mark.parametrize(
    "update_action, expected",
    [
        ("", AlertStatus.FIRING),
        ("commented", AlertStatus.FIRING),
        ("acknowledged", AlertStatus.ACKNOWLEDGED),
        ("acknowledged and commented", AlertStatus.ACKNOWLEDGED),
        ("unacknowledged", AlertStatus.FIRING),
        ("suppressed", AlertStatus.SUPPRESSED),
        ("suppressed indefinitely", AlertStatus.SUPPRESSED),
        ("suppressed until 2026.12.22 10:15:00", AlertStatus.SUPPRESSED),
        ("commented and suppressed indefinitely", AlertStatus.SUPPRESSED),
        ("unsuppressed", AlertStatus.FIRING),
    ],
)
def test_update_action_maps_to_status(update_action, expected):
    alert = ZabbixProvider._format_alert(_payload(update_action))
    assert alert.status == expected.value
