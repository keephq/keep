"""
Itoc360Provider sends Keep alerts to ITOC360 as trigger/resolve events.
"""

import dataclasses

import pydantic
import requests

from keep.api.models.alert import AlertSeverity
from keep.contextmanager.contextmanager import ContextManager
from keep.exceptions.provider_exception import ProviderException
from keep.providers.base.base_provider import BaseProvider
from keep.providers.models.provider_config import ProviderConfig
from keep.validation.fields import HttpsUrl

DEFAULT_BASE_URL = "https://api.itoc360.app"
EVENTS_PATH = "/functions/v1/events"


@pydantic.dataclasses.dataclass
class Itoc360ProviderAuthConfig:
    """
    ITOC360 authentication configuration.
    """

    source_token: str = dataclasses.field(
        metadata={
            "required": True,
            "description": "ITOC360 source token",
            "hint": "Token of a Zapier-type source created in ITOC360",
            "sensitive": True,
        }
    )
    base_url: HttpsUrl = dataclasses.field(
        metadata={
            "required": False,
            "description": "ITOC360 API base URL",
            "hint": DEFAULT_BASE_URL,
            "validation": "https_url",
        },
        default=DEFAULT_BASE_URL,
    )


class Itoc360Provider(BaseProvider):
    """Send alerts to ITOC360."""

    PROVIDER_DISPLAY_NAME = "ITOC360"
    PROVIDER_CATEGORY = ["Incident Management"]
    PROVIDER_TAGS = ["alert"]

    ITOC360_SEVERITIES = {"critical", "high", "medium", "low"}
    DEFAULT_SEVERITY = "high"

    # Keep severity -> ITOC360 severity
    SEVERITY_MAP = {
        AlertSeverity.CRITICAL.value: "critical",
        AlertSeverity.HIGH.value: "high",
        AlertSeverity.WARNING.value: "medium",
        AlertSeverity.INFO.value: "low",
        AlertSeverity.LOW.value: "low",
    }

    RESOLVE_STATUSES = {"resolve", "resolved", "ok"}

    def __init__(
        self, context_manager: ContextManager, provider_id: str, config: ProviderConfig
    ):
        super().__init__(context_manager, provider_id, config)

    def validate_config(self):
        self.authentication_config = Itoc360ProviderAuthConfig(
            **self.config.authentication
        )

    def dispose(self):
        """
        No need to dispose of anything, so just do nothing.
        """
        pass

    @classmethod
    def _map_severity(cls, severity: object) -> str:
        value = str(getattr(severity, "value", severity) or "").strip().lower()
        if value in cls.ITOC360_SEVERITIES:
            return value
        return cls.SEVERITY_MAP.get(value, cls.DEFAULT_SEVERITY)

    @classmethod
    def _map_status(cls, status: object) -> str:
        value = str(getattr(status, "value", status) or "").strip().lower()
        return "resolve" if value in cls.RESOLVE_STATUSES else "trigger"

    def _notify(
        self,
        id: str = "",
        title: str = "",
        message: str = "",
        severity: str = DEFAULT_SEVERITY,
        status: str = "trigger",
        **kwargs: dict,
    ) -> dict:
        """
        Send a trigger or resolve event to ITOC360.

        Args:
            id (str): Deduplication key; send the same id with status resolve to close the alert
            title (str): Alert title
            message (str): Alert message
            severity (str): Keep severity (critical, high, warning, info, low) or ITOC360 severity (critical, high, medium, low)
            status (str): trigger or resolve (Keep's firing and resolved are also accepted)
        """
        if not id or not title:
            raise ProviderException("ITOC360 notify requires 'id' and 'title'")

        payload = {
            "id": str(id),
            "title": title,
            "status": self._map_status(status),
            "severity": self._map_severity(severity),
            "message": message,
        }
        base_url = str(self.authentication_config.base_url).rstrip("/")
        url = f"{base_url}{EVENTS_PATH}"

        self.logger.info(
            "Sending event to ITOC360",
            extra={"itoc360_status": payload["status"], "itoc360_id": payload["id"]},
        )
        try:
            resp = requests.post(
                url,
                json=payload,
                headers={
                    "Authorization": f"Bearer {self.authentication_config.source_token}"
                },
                timeout=10,
            )
        except requests.RequestException as e:
            self.logger.exception("Failed to reach ITOC360")
            raise ProviderException(
                f"Failed to reach ITOC360: {e.__class__.__name__}"
            ) from e

        if not resp.ok:
            self.logger.error(
                "ITOC360 notify failed",
                extra={"status_code": resp.status_code, "response": resp.text[:500]},
            )
            raise ProviderException(f"ITOC360 returned HTTP {resp.status_code}")

        try:
            return resp.json()
        except ValueError:
            return {"status_code": resp.status_code}


if __name__ == "__main__":
    import logging
    import os

    logging.basicConfig(level=logging.DEBUG, handlers=[logging.StreamHandler()])
    context_manager = ContextManager(
        tenant_id="singletenant",
        workflow_id="test",
    )
    source_token = os.environ.get("ITOC360_SOURCE_TOKEN")
    if not source_token:
        raise SystemExit("ITOC360_SOURCE_TOKEN is not set")

    config = ProviderConfig(
        description="ITOC360 Output Provider",
        authentication={"source_token": source_token},
    )
    provider = Itoc360Provider(context_manager, provider_id="itoc360", config=config)
    print(
        provider.notify(
            id="keep-test-alert",
            title="Keep test alert",
            message="Test alert sent from Keep",
            severity="critical",
            status="trigger",
        )
    )
