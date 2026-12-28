import copy

from keep.api.models.alert import AlertSeverity
from keep.providers.gcpmonitoring_provider.alerts_mock import ALERTS
from keep.providers.gcpmonitoring_provider.gcpmonitoring_provider import (
    GcpmonitoringProvider,
)


def _payload(**incident_overrides):
    payload = copy.deepcopy(ALERTS["5XX_errors_production"]["payload"])
    payload["incident"].update(incident_overrides)
    return payload


def test_severity_from_lowercase_policy_user_label():
    # GCP only allows lowercase label values, so a "severity" user label
    # set via Terraform or the console always arrives lowercase.
    alert = GcpmonitoringProvider._format_alert(
        _payload(policy_user_labels={"team": "platform", "severity": "critical"})
    )
    assert alert.severity == AlertSeverity.CRITICAL.value


def test_severity_field_still_takes_precedence():
    alert = GcpmonitoringProvider._format_alert(
        _payload(
            severity="Warning",
            policy_user_labels={"severity": "critical"},
        )
    )
    assert alert.severity == AlertSeverity.WARNING.value


def test_no_severity_defaults_to_info():
    alert = GcpmonitoringProvider._format_alert(_payload(policy_user_labels={}))
    assert alert.severity == AlertSeverity.INFO.value
