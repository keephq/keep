"""
FarazsmsProvider is a class that implements the BaseProvider interface for sending SMS alerts via Faraz SMS.
"""

import dataclasses
from typing import Any, Optional, Union

import pydantic
import requests

from keep.contextmanager.contextmanager import ContextManager
from keep.exceptions.provider_exception import ProviderException
from keep.providers.base.base_provider import BaseProvider
from keep.providers.models.provider_config import ProviderConfig

DEFAULT_API_URL = "https://api.farazsms.com"
SIMPLE_SMS_PATH = "/ws/v1/sms/simple"
PATTERN_SMS_PATH = "/ws/v1/sms/pattern"
REQUEST_TIMEOUT_SECONDS = 30


@pydantic.dataclasses.dataclass
class FarazsmsProviderAuthConfig:
    """Faraz SMS authentication configuration."""

    api_key: str = dataclasses.field(
        metadata={
            "required": True,
            "description": "Faraz SMS Web Service API Key (sent in the Api-Key header)",
            "sensitive": True,
            "documentation_url": "https://docs.farazsms.com",
        }
    )

    line_number: str = dataclasses.field(
        metadata={
            "required": True,
            "description": "Faraz SMS sender line number (e.g. 3000505)",
            "sensitive": False,
            "documentation_url": "https://docs.farazsms.com",
        }
    )

    api_url: str = dataclasses.field(
        default=DEFAULT_API_URL,
        metadata={
            "required": False,
            "description": "Faraz SMS API base URL (defaults to https://api.farazsms.com)",
            "sensitive": False,
            "documentation_url": "https://docs.farazsms.com",
        },
    )


class FarazsmsProvider(BaseProvider):
    """Send SMS alert notifications via Faraz SMS."""

    PROVIDER_DISPLAY_NAME = "Faraz SMS"
    PROVIDER_CATEGORY = ["Collaboration"]
    PROVIDER_TAGS = ["messaging"]

    def __init__(
        self, context_manager: ContextManager, provider_id: str, config: ProviderConfig
    ):
        super().__init__(context_manager, provider_id, config)

    def validate_config(self):
        self.authentication_config = FarazsmsProviderAuthConfig(
            **self.config.authentication
        )

    def dispose(self):
        """Nothing to dispose for Faraz SMS HTTP provider."""
        pass

    @staticmethod
    def _parse_recipients(recipients: Union[str, list[str]]) -> list[str]:
        if isinstance(recipients, str):
            raw_list = recipients.split(",")
        elif isinstance(recipients, list):
            raw_list = [str(r) for r in recipients]
        else:
            return []
        return [item.strip() for item in raw_list if item and item.strip()]

    def _notify(
        self,
        message: str = "",
        recipients: Union[str, list[str]] = "",
        line_number: str = "",
        number_format: str = "english",
        pattern_code: str = "",
        attributes: Optional[dict[str, Any]] = None,
        **kwargs: dict,
    ):
        """
        Send an SMS notification using the official Faraz SMS REST API.

        Args:
            message (str): SMS text for simple SMS sending.
            recipients (str | list[str]): Recipient phone number(s). Accepts a comma-separated string or list.
            line_number (str, optional): Override sender line number from auth config.
            number_format (str, optional): Digit format ("english" or "persian"). Defaults to "english".
            pattern_code (str, optional): Pattern code to send a pattern SMS via /ws/v1/sms/pattern.
            attributes (dict, optional): Key/value template attributes for pattern SMS.
        """
        self.logger.debug("Notifying alert SMS via Faraz SMS")

        parsed_recipients = self._parse_recipients(recipients)
        if not parsed_recipients:
            raise ProviderException(
                f"{self.__class__.__name__} failed to notify alert SMS via Faraz SMS: recipients is required"
            )

        sender_line = (line_number or self.authentication_config.line_number or "").strip()
        if not sender_line:
            raise ProviderException(
                f"{self.__class__.__name__} failed to notify alert SMS via Faraz SMS: line_number is required"
            )

        base_url = (self.authentication_config.api_url or DEFAULT_API_URL).rstrip("/")
        headers = {
            "Api-Key": self.authentication_config.api_key,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }

        if pattern_code and pattern_code.strip():
            if len(parsed_recipients) > 1:
                raise ProviderException(
                    f"{self.__class__.__name__} failed to notify alert SMS via Faraz SMS: pattern SMS supports a single recipient"
                )
            endpoint = f"{base_url}{PATTERN_SMS_PATH}"
            payload: dict[str, Any] = {
                "code": pattern_code.strip(),
                "attributes": attributes or {},
                "recipient": parsed_recipients[0],
                "line_number": sender_line,
            }
        else:
            if not message or not message.strip():
                raise ProviderException(
                    f"{self.__class__.__name__} failed to notify alert SMS via Faraz SMS: message is required"
                )
            endpoint = f"{base_url}{SIMPLE_SMS_PATH}"
            payload = {
                "line_number": sender_line,
                "text": message,
                "recipients": parsed_recipients,
                "number_format": number_format or "english",
            }

        try:
            response = requests.post(
                endpoint,
                json=payload,
                headers=headers,
                timeout=REQUEST_TIMEOUT_SECONDS,
            )
            if not response.ok:
                raise ProviderException(
                    f"{self.__class__.__name__} failed to notify alert SMS via Faraz SMS "
                    f"(HTTP {response.status_code}): {response.text}"
                )
            self.logger.debug("SMS sent via Faraz SMS")
            try:
                return response.json()
            except ValueError:
                return {"status": "ok", "status_code": response.status_code}
        except ProviderException:
            raise
        except Exception as e:
            self.logger.warning(
                "Failed to send SMS via Faraz SMS", extra={"reason": str(e)}
            )
            raise ProviderException(
                f"{self.__class__.__name__} failed to notify alert SMS via Faraz SMS: {e}"
            )
