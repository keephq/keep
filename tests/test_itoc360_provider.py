from unittest.mock import MagicMock, patch

import pytest
import requests

from keep.api.models.alert import AlertSeverity, AlertStatus
from keep.contextmanager.contextmanager import ContextManager
from keep.exceptions.provider_exception import ProviderException
from keep.providers.itoc360_provider.itoc360_provider import Itoc360Provider
from keep.providers.models.provider_config import ProviderConfig

TOKEN = "test-source-token"


def make_provider(authentication: dict | None = None) -> Itoc360Provider:
    context_manager = ContextManager(
        tenant_id="test-tenant", workflow_id="test-workflow"
    )
    config = ProviderConfig(
        description="ITOC360 Output Provider",
        authentication=authentication or {"source_token": TOKEN},
    )
    return Itoc360Provider(context_manager, provider_id="itoc360-test", config=config)


def ok_response(json_body: dict | None = None) -> MagicMock:
    response = MagicMock()
    response.ok = True
    response.status_code = 200
    response.json.return_value = json_body or {"ok": True}
    return response


@patch("keep.providers.itoc360_provider.itoc360_provider.requests.post")
def test_trigger_sends_expected_request(mock_post):
    mock_post.return_value = ok_response({"ok": True})
    provider = make_provider()

    result = provider.notify(
        id="alert-1",
        title="CPU high",
        message="CPU above 90%",
        severity="critical",
        status="firing",
    )

    assert result == {"ok": True}
    mock_post.assert_called_once()
    args, kwargs = mock_post.call_args
    assert args[0] == "https://api.itoc360.app/functions/v1/events"
    assert kwargs["headers"] == {"Authorization": f"Bearer {TOKEN}"}
    assert kwargs["timeout"] == 10
    assert kwargs["json"] == {
        "id": "alert-1",
        "title": "CPU high",
        "status": "trigger",
        "severity": "critical",
        "message": "CPU above 90%",
    }


@pytest.mark.parametrize(
    "status, expected",
    [
        ("resolve", "resolve"),
        ("resolved", "resolve"),
        ("RESOLVED", "resolve"),
        (AlertStatus.RESOLVED, "resolve"),
        ("trigger", "trigger"),
        ("firing", "trigger"),
        (AlertStatus.FIRING, "trigger"),
        ("", "trigger"),
    ],
)
@patch("keep.providers.itoc360_provider.itoc360_provider.requests.post")
def test_status_mapping(mock_post, status, expected):
    mock_post.return_value = ok_response()
    make_provider().notify(id="a", title="t", status=status)
    assert mock_post.call_args.kwargs["json"]["status"] == expected


@pytest.mark.parametrize(
    "severity, expected",
    [
        ("critical", "critical"),
        ("high", "high"),
        ("warning", "medium"),
        ("info", "low"),
        ("low", "low"),
        ("medium", "medium"),
        ("CRITICAL", "critical"),
        (AlertSeverity.WARNING, "medium"),
        (AlertSeverity.INFO, "low"),
        ("something-else", "high"),
        ("", "high"),
        (None, "high"),
    ],
)
@patch("keep.providers.itoc360_provider.itoc360_provider.requests.post")
def test_severity_mapping(mock_post, severity, expected):
    mock_post.return_value = ok_response()
    make_provider().notify(id="a", title="t", severity=severity)
    assert mock_post.call_args.kwargs["json"]["severity"] == expected


@patch("keep.providers.itoc360_provider.itoc360_provider.requests.post")
def test_custom_base_url_with_trailing_slash(mock_post):
    mock_post.return_value = ok_response()
    provider = make_provider(
        {"source_token": TOKEN, "base_url": "https://staging.itoc360.app/"}
    )
    provider.notify(id="a", title="t")
    assert (
        mock_post.call_args.args[0] == "https://staging.itoc360.app/functions/v1/events"
    )


@patch("keep.providers.itoc360_provider.itoc360_provider.requests.post")
def test_http_error_raises_provider_exception(mock_post):
    response = MagicMock()
    response.ok = False
    response.status_code = 401
    response.text = "unauthorized"
    mock_post.return_value = response

    with pytest.raises(ProviderException, match="HTTP 401"):
        make_provider().notify(id="a", title="t")


@patch("keep.providers.itoc360_provider.itoc360_provider.requests.post")
def test_connection_error_raises_provider_exception(mock_post):
    mock_post.side_effect = requests.ConnectionError("boom")
    with pytest.raises(ProviderException, match="Failed to reach ITOC360"):
        make_provider().notify(id="a", title="t")


@patch("keep.providers.itoc360_provider.itoc360_provider.requests.post")
def test_non_json_response_returns_status_code(mock_post):
    response = ok_response()
    response.json.side_effect = ValueError("no json")
    mock_post.return_value = response
    assert make_provider().notify(id="a", title="t") == {"status_code": 200}


@pytest.mark.parametrize("kwargs", [{"title": "t"}, {"id": "a"}, {}])
@patch("keep.providers.itoc360_provider.itoc360_provider.requests.post")
def test_missing_id_or_title_raises(mock_post, kwargs):
    with pytest.raises(ProviderException):
        make_provider().notify(**kwargs)
    mock_post.assert_not_called()


def test_missing_source_token_fails_validation():
    with pytest.raises(Exception):
        make_provider({"base_url": "https://api.itoc360.app"})


def test_non_https_base_url_fails_validation():
    with pytest.raises(Exception):
        make_provider({"source_token": TOKEN, "base_url": "http://api.itoc360.app"})
