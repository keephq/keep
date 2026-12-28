import json
from unittest.mock import MagicMock, patch

import pytest

from keep.contextmanager.contextmanager import ContextManager
from keep.providers.appdynamics_provider.appdynamics_provider import AppdynamicsProvider
from keep.providers.models.provider_config import ProviderConfig


def _provider():
    config = ProviderConfig(
        description="AppDynamics Provider",
        authentication={
            "appDynamicsAccountName": "acme",
            "appId": "1",
            "host": "https://acme.saas.appdynamics.com",
            "appDynamicsAccessToken": "t",
        },
    )
    return AppdynamicsProvider(ContextManager(tenant_id="test"), "appd-test", config)


@pytest.mark.parametrize(
    "keep_api_url, expected_host",
    [
        (
            "https://soc.example.com/alerts/event?provider_type=appdynamics",
            "soc.example.com/alerts",
        ),
        (
            "http://host.docker.internal:8080/alerts/event?provider_type=appdynamics",
            "host.docker.internal:8080/alerts",
        ),
        (
            "https://api.keephq.dev/alerts/event?provider_type=appdynamics",
            "api.keephq.dev/alerts",
        ),
    ],
)
def test_template_host_keeps_full_hostname(keep_api_url, expected_host):
    provider = _provider()
    sent = {}

    def fake_post(url, files, headers, auth):
        sent["template"] = json.loads(files["template"].read())
        response = MagicMock()
        response.json.return_value = {"success": True}
        return response

    with patch(
        "keep.providers.appdynamics_provider.appdynamics_provider.requests.post",
        side_effect=fake_post,
    ):
        provider._AppdynamicsProvider__create_http_response_template(
            keep_api_url, "api-key"
        )

    assert sent["template"][0]["host"] == expected_host
