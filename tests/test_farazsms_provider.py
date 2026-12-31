"""Unit tests for FarazsmsProvider."""

from unittest.mock import MagicMock, patch

import pytest

from keep.contextmanager.contextmanager import ContextManager
from keep.exceptions.provider_exception import ProviderException
from keep.providers.farazsms_provider.farazsms_provider import (
    DEFAULT_API_URL,
    PATTERN_SMS_PATH,
    SIMPLE_SMS_PATH,
    FarazsmsProvider,
)
from keep.providers.models.provider_config import ProviderConfig


@pytest.fixture
def farazsms_provider():
    context_manager = MagicMock(spec=ContextManager)
    context_manager.tenant_id = "test-tenant"
    config = ProviderConfig(
        description="Test Faraz SMS Provider",
        authentication={
            "api_key": "test-faraz-api-key",
            "line_number": "3000505",
        },
    )
    return FarazsmsProvider(
        context_manager=context_manager,
        provider_id="farazsms-test",
        config=config,
    )


def test_notify_simple_sms_success(farazsms_provider):
    mock_resp = MagicMock()
    mock_resp.ok = True
    mock_resp.status_code = 200
    mock_resp.json.return_value = {"status": "OK", "code": 200}

    with patch("requests.post", return_value=mock_resp) as mock_post:
        result = farazsms_provider._notify(
            message="Production API latency spike",
            recipients="+989120000000, +989120000001",
        )

    assert result == {"status": "OK", "code": 200}
    mock_post.assert_called_once_with(
        f"{DEFAULT_API_URL}{SIMPLE_SMS_PATH}",
        json={
            "line_number": "3000505",
            "text": "Production API latency spike",
            "recipients": ["+989120000000", "+989120000001"],
            "number_format": "english",
        },
        headers={
            "Api-Key": "test-faraz-api-key",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        timeout=30,
    )


def test_notify_pattern_sms_success(farazsms_provider):
    mock_resp = MagicMock()
    mock_resp.ok = True
    mock_resp.status_code = 200
    mock_resp.json.return_value = {"status": "OK", "code": 200}

    with patch("requests.post", return_value=mock_resp) as mock_post:
        farazsms_provider._notify(
            recipients=["+989120000000"],
            pattern_code="alert-pattern-1",
            attributes={"service": "payments", "severity": "critical"},
        )

    mock_post.assert_called_once_with(
        f"{DEFAULT_API_URL}{PATTERN_SMS_PATH}",
        json={
            "code": "alert-pattern-1",
            "attributes": {"service": "payments", "severity": "critical"},
            "recipient": "+989120000000",
            "line_number": "3000505",
        },
        headers={
            "Api-Key": "test-faraz-api-key",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        timeout=30,
    )


def test_notify_missing_recipients_raises(farazsms_provider):
    with pytest.raises(ProviderException, match="recipients is required"):
        farazsms_provider._notify(message="Alert!", recipients="")


def test_notify_missing_message_raises(farazsms_provider):
    with pytest.raises(ProviderException, match="message is required"):
        farazsms_provider._notify(message="", recipients="+989120000000")


def test_notify_pattern_multiple_recipients_raises(farazsms_provider):
    with pytest.raises(ProviderException, match="single recipient"):
        farazsms_provider._notify(
            recipients=["+989120000000", "+989120000001"],
            pattern_code="alert-pattern-1",
        )


def test_notify_http_error_raises(farazsms_provider):
    mock_resp = MagicMock()
    mock_resp.ok = False
    mock_resp.status_code = 401
    mock_resp.text = '{"error":"unauthorized"}'

    with patch("requests.post", return_value=mock_resp):
        with pytest.raises(ProviderException, match="HTTP 401"):
            farazsms_provider._notify(
                message="Alert!",
                recipients="+989120000000",
            )
