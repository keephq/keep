"""Tests for the VictoriaMetrics provider query method."""

from unittest.mock import MagicMock, patch

import pytest

from keep.contextmanager.contextmanager import ContextManager
from keep.providers.models.provider_config import ProviderConfig
from keep.providers.victoriametrics_provider.victoriametrics_provider import (
    VictoriametricsProvider,
)

BACKEND_URL = "https://vm.example.com/select/4/7/prometheus"


def _build_provider() -> VictoriametricsProvider:
    config = ProviderConfig(
        id="vm-test",
        description="VictoriaMetrics Test Provider",
        authentication={"VMBackendURL": BACKEND_URL},
    )
    return VictoriametricsProvider(ContextManager(tenant_id="test"), "vm-test", config)


@pytest.mark.parametrize(
    ("query_type", "endpoint", "payload", "expected"),
    [
        (
            "query",
            "query",
            {"data": {"result": [{"metric": {"__name__": "up"}}]}},
            [{"metric": {"__name__": "up"}}],
        ),
        (
            "query_range",
            "query_range",
            {"data": {"result": [{"metric": {"__name__": "up"}, "values": []}]}},
            {"data": {"result": [{"metric": {"__name__": "up"}, "values": []}]}},
        ),
    ],
)
def test_query_metrics_uses_backend_and_returns_structured_results(
    query_type, endpoint, payload, expected
):
    provider = _build_provider()
    response = MagicMock(status_code=200)
    response.json.return_value = payload

    with patch("requests.get", return_value=response) as get:
        result = provider.query_metrics(
            query="up",
            query_type=query_type,
            start="100",
            end="200",
            step="15s",
        )

    assert result == expected
    assert get.call_args.args[0] == f"{BACKEND_URL}/api/v1/{endpoint}"
    assert get.call_args.kwargs["params"]["query"] == "up"


@pytest.mark.parametrize(
    "kwargs, message",
    [
        ({"query": " "}, "query must not be empty"),
        ({"query": "up", "query_type": "invalid"}, "query_type must be"),
        (
            {"query": "up", "query_type": "query_range"},
            "start, end, and step are required",
        ),
    ],
)
def test_query_metrics_rejects_invalid_arguments(kwargs, message):
    provider = _build_provider()
    with pytest.raises(ValueError, match=message):
        provider.query_metrics(**kwargs)
