"""Tests for the VictoriaLogs provider query method."""

from unittest.mock import patch

import pytest

from keep.contextmanager.contextmanager import ContextManager
from keep.providers.models.provider_config import ProviderConfig
from keep.providers.victorialogs_provider.victorialogs_provider import (
    VictorialogsProvider,
)

HOST_URL = "http://victorialogs.example.com:9428"


def _build_provider(**authentication) -> VictorialogsProvider:
    config = ProviderConfig(
        description="VictoriaLogs Provider",
        authentication={"host_url": HOST_URL, **authentication},
    )
    return VictorialogsProvider(
        ContextManager(tenant_id="test"), "victorialogs-test", config
    )


def test_query_logs_applies_default_time_range():
    provider = _build_provider(account_id="4", project_id="7")
    with patch.object(provider, "_query", return_value=[{"_msg": "error"}]) as query:
        result = provider.query_logs("*")

    assert result == [{"_msg": "error"}]
    assert query.call_args.kwargs == {
        "queryType": "query",
        "query": "_time:1h *",
        "limit": "20",
        "timeout": "30s",
        "account_id": "4",
        "project_id": "7",
    }


def test_query_logs_preserves_an_explicit_time_filter():
    provider = _build_provider()
    with patch.object(provider, "_query", return_value=[]) as query:
        provider.query_logs("_time:24h error")

    assert query.call_args.kwargs["query"] == "_time:24h error"


@pytest.mark.parametrize(
    "kwargs, message",
    [
        ({"query": " "}, "query must not be empty"),
        ({"query": "*", "limit": 0}, "limit must be between 1 and 1000"),
        ({"query": "*", "timeout": 121}, "timeout must be between 1 and 120"),
        ({"query": "*", "time_range": "1h *"}, "time_range must be a positive"),
    ],
)
def test_query_logs_rejects_invalid_arguments(kwargs, message):
    provider = _build_provider()
    with pytest.raises(ValueError, match=message):
        provider.query_logs(**kwargs)
