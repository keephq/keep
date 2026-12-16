import pytest

from keep.api.models.alert import AlertSeverity, AlertStatus
from keep.providers.datadog_provider.datadog_provider import DatadogProvider


def _event(**overrides):
    event = {
        "id": "1234567890",
        "title": "[Triggered] CPU is high",
        "body": "CPU is high on host-1",
        "last_updated": "1700000000000",
        "alert_transition": "Triggered",
        "severity": "P2",
        "monitor_id": "42",
    }
    event.update(overrides)
    return event


@pytest.mark.parametrize(
    "tags",
    [
        "env:prod,service:api",  # monitor tag not present
        "",  # empty $TAGS
        None,  # key absent (see below)
    ],
)
def test_format_alert_without_monitor_tag(tags):
    """A webhook whose tags do not contain the literal ``monitor`` tag must still
    produce an alert instead of raising ValueError (list.remove)."""
    event = _event()
    if tags is not None:
        event["tags"] = tags

    alert = DatadogProvider._format_alert(event)

    assert alert.status == AlertStatus.FIRING.value
    assert alert.severity == AlertSeverity.HIGH.value
    if tags == "env:prod,service:api":
        assert alert.tags == {"env": "prod", "service": "api"}
        assert alert.service == "api"


def test_format_alert_with_monitor_tag_still_dropped():
    alert = DatadogProvider._format_alert(_event(tags="monitor,env:prod,service:api"))

    assert alert.tags == {"env": "prod", "service": "api"}
    assert alert.service == "api"
