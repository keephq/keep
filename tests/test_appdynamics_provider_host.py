import json
from unittest.mock import MagicMock, patch

import pytest

from keep.contextmanager.contextmanager import ContextManager
from keep.providers.appdynamics_provider.appdynamics_provider import (
    AppdynamicsProvider,
)
from keep.providers.models.provider_config import ProviderConfig


def _provider():
    config = ProviderConfig(
        id="appdynamics-test",
        description="AppDynamics Test Provider",
        authentication={
            "appDynamicsAccountName": "account",
            "appId": "123",
            "host": "https://example.saas.appdynamics.com",
            "appDynamicsAccessToken": "token",
        },
    )
    return AppdynamicsProvider(
        ContextManager(tenant_id="singletenant", workflow_id="test-appdynamics"),
        provider_id="appdynamics-test",
        config=config,
    )


@pytest.mark.parametrize(
    ("keep_api_url", "expected_host"),
    [
        ("https://test.example.com/alerts?source=appdynamics", "test.example.com"),
        (
            "https://staging.example.com/alerts?source=appdynamics",
            "staging.example.com",
        ),
        ("http://prod.example.com/alerts?source=appdynamics", "prod.example.com"),
        ("https://api.example.com/alerts?source=appdynamics", "api.example.com"),
    ],
)
def test_http_response_template_host(keep_api_url, expected_host):
    captured = {}

    def fake_post(*args, **kwargs):
        template_file = kwargs["files"]["template"]
        template_file.seek(0)
        captured["template"] = json.load(template_file)
        response = MagicMock()
        response.json.return_value = {"success": True}
        return response

    provider = _provider()
    with patch(
        "keep.providers.appdynamics_provider.appdynamics_provider.requests.post",
        side_effect=fake_post,
    ):
        provider._AppdynamicsProvider__create_http_response_template(
            keep_api_url=keep_api_url, api_key="test-key"
        )

    assert captured["template"][0]["host"] == expected_host
