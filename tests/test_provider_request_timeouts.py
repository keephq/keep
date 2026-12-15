import socket
from unittest.mock import MagicMock, patch

import pytest
import requests

from keep.contextmanager.contextmanager import ContextManager
from keep.providers.asana_provider.asana_provider import AsanaProvider
from keep.providers.auth0_provider.auth0_provider import Auth0Provider
from keep.providers.axiom_provider.axiom_provider import AxiomProvider
from keep.providers.base.base_provider import BaseProvider
from keep.providers.discord_provider.discord_provider import DiscordProvider
from keep.providers.models.provider_config import ProviderConfig


@pytest.fixture
def context_manager():
    return ContextManager(
        tenant_id="singletenant", workflow_id="test-provider-timeouts"
    )


def _asana_provider(context_manager):
    config = ProviderConfig(
        id="asana-test",
        description="Asana Test Provider",
        authentication={"pat_token": "asana-token"},
    )
    return AsanaProvider(context_manager, provider_id="asana-test", config=config)


def _auth0_provider(context_manager, domain="https://tenant.example.auth0.com"):
    config = ProviderConfig(
        id="auth0-test",
        description="Auth0 Test Provider",
        authentication={"domain": domain, "token": "auth0-token"},
    )
    return Auth0Provider(context_manager, provider_id="auth0-test", config=config)


def _axiom_provider(context_manager):
    config = ProviderConfig(
        id="axiom-test",
        description="Axiom Test Provider",
        authentication={"api_token": "axiom-token", "organization_id": "org-1"},
    )
    return AxiomProvider(context_manager, provider_id="axiom-test", config=config)


def _discord_provider(
    context_manager, webhook_url="https://discord.com/api/webhooks/123/abc"
):
    config = ProviderConfig(
        id="discord-test",
        description="Discord Test Provider",
        authentication={"webhook_url": webhook_url},
    )
    return DiscordProvider(context_manager, provider_id="discord-test", config=config)


@patch("requests.post")
def test_base_provider_push_alert_passes_default_timeout(
    mock_post, context_manager, monkeypatch
):
    monkeypatch.setenv("KEEP_API_URL", "http://127.0.0.1:9999")
    monkeypatch.setattr(ContextManager, "api_key", "test-api-key")
    mock_post.return_value = MagicMock()

    provider = _discord_provider(context_manager)
    provider._push_alert({"name": "disk-full"})

    mock_post.assert_called_once()
    assert mock_post.call_args.kwargs["timeout"] == BaseProvider.DEFAULT_TIMEOUT


@patch("requests.put")
@patch("requests.post")
@patch("requests.get")
def test_asana_provider_passes_default_timeout(
    mock_get, mock_post, mock_put, context_manager
):
    get_resp = MagicMock(status_code=200)
    get_resp.json.return_value = {"data": []}
    mock_get.return_value = get_resp

    post_resp = MagicMock(status_code=201)
    post_resp.json.return_value = {"data": {"gid": "1"}}
    mock_post.return_value = post_resp

    put_resp = MagicMock(status_code=200)
    put_resp.json.return_value = {"data": {"gid": "1"}}
    mock_put.return_value = put_resp

    provider = _asana_provider(context_manager)
    assert provider.validate_scopes() == {"authenticated": True}
    assert provider.notify(name="t", projects=["p"]) == {"gid": "1"}
    assert provider.query(task_id="1", completed=True) == {"gid": "1"}

    assert mock_get.call_args.kwargs["timeout"] == AsanaProvider.DEFAULT_TIMEOUT
    assert mock_post.call_args.kwargs["timeout"] == AsanaProvider.DEFAULT_TIMEOUT
    assert mock_put.call_args.kwargs["timeout"] == AsanaProvider.DEFAULT_TIMEOUT


@patch("requests.get")
def test_auth0_provider_passes_default_timeout(mock_get, context_manager):
    resp = MagicMock()
    resp.json.return_value = [{"log_id": "1"}]
    mock_get.return_value = resp

    provider = _auth0_provider(context_manager)
    assert provider.query(log_type="f") == [{"log_id": "1"}]

    mock_get.assert_called_once()
    assert mock_get.call_args.kwargs["timeout"] == Auth0Provider.DEFAULT_TIMEOUT


@patch("requests.post")
def test_axiom_provider_passes_default_timeout(mock_post, context_manager):
    resp = MagicMock()
    resp.json.return_value = {"matches": []}
    mock_post.return_value = resp

    provider = _axiom_provider(context_manager)
    assert provider.query(dataset="logs") == {"matches": []}

    mock_post.assert_called_once()
    assert mock_post.call_args.kwargs["timeout"] == AxiomProvider.DEFAULT_TIMEOUT


@patch("requests.post")
def test_discord_provider_passes_default_timeout(mock_post, context_manager):
    mock_post.return_value = MagicMock(status_code=204)

    provider = _discord_provider(context_manager)
    provider.notify(content="hello")

    mock_post.assert_called_once()
    assert mock_post.call_args.kwargs["timeout"] == DiscordProvider.DEFAULT_TIMEOUT


@pytest.mark.parametrize("kind", ["push_alert", "auth0", "axiom", "discord"])
def test_providers_timeout_on_hung_server(context_manager, monkeypatch, kind):
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen(1)
        url = f"http://127.0.0.1:{server.getsockname()[1]}"

        monkeypatch.setattr(BaseProvider, "DEFAULT_TIMEOUT", (0.1, 0.1))

        if kind == "push_alert":
            monkeypatch.setenv("KEEP_API_URL", url)
            monkeypatch.setattr(ContextManager, "api_key", "test-api-key")
            provider = _discord_provider(context_manager)
            with pytest.raises(requests.exceptions.Timeout):
                provider._push_alert({"name": "hung"})
        elif kind == "auth0":
            provider = _auth0_provider(context_manager, domain=url)
            with pytest.raises(requests.exceptions.Timeout):
                provider.query(log_type="f")
        elif kind == "axiom":
            provider = _axiom_provider(context_manager)
            with pytest.raises(requests.exceptions.Timeout):
                provider.query(dataset="logs", datasets_api_url=url)
        else:
            provider = _discord_provider(context_manager)
            provider.authentication_config.webhook_url = f"{url}/hook"
            with pytest.raises(requests.exceptions.Timeout):
                provider.notify(content="hi")
