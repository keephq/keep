"""
Mezmo (formerly LogDNA) provider for Keep.

Mezmo is a log management and analysis platform. This provider receives
webhook alerts from Mezmo and converts them into Keep's AlertDto format.
"""

import datetime

from keep.api.models.alert import AlertDto, AlertSeverity, AlertStatus
from keep.contextmanager.contextmanager import ContextManager
from keep.providers.base.base_provider import BaseProvider
from keep.providers.models.provider_config import ProviderConfig


class MezmoProvider(BaseProvider):
    """Receive alerts from Mezmo (LogDNA) via webhooks."""

    PROVIDER_DISPLAY_NAME = "Mezmo"
    PROVIDER_TAGS = ["alert"]
    PROVIDER_CATEGORY = ["Monitoring"]
    FINGERPRINT_FIELDS = ["id"]

    webhook_description = ""
    webhook_template = ""
    webhook_markdown = """
To send alerts from Mezmo to Keep, configure a webhook in Mezmo:

1. In Mezmo, go to **Settings** > **Alerts**.
2. Create or edit an alert.
3. Under **Notification channels**, select **Webhook**.
4. Set the URL to `{keep_webhook_api_url}`.
5. Add a header with key `x-api-key` and value `{api_key}`.
6. Save the alert configuration.
"""

    SEVERITIES_MAP = {
        "critical": AlertSeverity.CRITICAL,
        "fatal": AlertSeverity.CRITICAL,
        "error": AlertSeverity.HIGH,
        "warn": AlertSeverity.WARNING,
        "warning": AlertSeverity.WARNING,
        "info": AlertSeverity.INFO,
        "debug": AlertSeverity.LOW,
        "trace": AlertSeverity.LOW,
        # Syslog numeric levels (RFC 5424)
        "0": AlertSeverity.CRITICAL,  # Emergency
        "1": AlertSeverity.CRITICAL,  # Alert
        "2": AlertSeverity.CRITICAL,  # Critical
        "3": AlertSeverity.HIGH,  # Error
        "4": AlertSeverity.WARNING,  # Warning
        "5": AlertSeverity.INFO,  # Notice
        "6": AlertSeverity.INFO,  # Informational
        "7": AlertSeverity.LOW,  # Debug
    }

    STATUS_MAP = {
        True: AlertStatus.RESOLVED,
        False: AlertStatus.FIRING,
    }

    def __init__(
        self, context_manager: ContextManager, provider_id: str, config: ProviderConfig
    ):
        super().__init__(context_manager, provider_id, config)

    def dispose(self):
        pass

    def validate_config(self):
        pass

    @staticmethod
    def _format_alert(
        event: dict, provider_instance: "BaseProvider" = None
    ) -> AlertDto | list[AlertDto]:
        alerts_data = event.get("alerts", [event])
        account = event.get("account", "unknown")

        if len(alerts_data) == 1:
            return MezmoProvider._convert_single_alert(alerts_data[0], account)

        return [
            MezmoProvider._convert_single_alert(alert, account) for alert in alerts_data
        ]

    @staticmethod
    def _convert_single_alert(alert: dict, account: str) -> AlertDto:
        name = alert.get("name", "Mezmo Alert")
        triggered_at = alert.get(
            "triggered_at",
            datetime.datetime.now(tz=datetime.timezone.utc).isoformat(),
        )

        is_resolved = alert.get("resolved", False) or alert.get("ended_at") is not None
        status = MezmoProvider.STATUS_MAP.get(is_resolved, AlertStatus.FIRING)

        raw_severity = str(alert.get("severity", alert.get("level", "info"))).lower()
        severity = MezmoProvider.SEVERITIES_MAP.get(raw_severity, AlertSeverity.INFO)
        if is_resolved and severity in (
            AlertSeverity.CRITICAL,
            AlertSeverity.HIGH,
            AlertSeverity.WARNING,
        ):
            severity = AlertSeverity.INFO

        description = alert.get("description") or ""
        lines = alert.get("lines")
        if lines is not None:
            description = f"{description} [Matched lines: {lines}]".strip()

        alert_id = f"mezmo-{account}-{name}-{triggered_at}"

        url = alert.get("url")

        labels = {
            k: v
            for k, v in {
                "account": account,
                "query": alert.get("query"),
                "alertType": alert.get("type"),
                "label": alert.get("label"),
                "resolved": str(is_resolved),
                "severity": raw_severity,
            }.items()
            if v is not None
        }

        return AlertDto(
            id=alert_id,
            name=name,
            description=description,
            status=status,
            severity=severity,
            lastReceived=triggered_at,
            source=["mezmo"],
            service=alert.get("label", account),
            url=url,
            labels=labels,
        )


if __name__ == "__main__":
    pass
