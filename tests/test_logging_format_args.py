import logging
from unittest.mock import MagicMock

import pytest

from keep.api.core import db as db_module
from keep.contextmanager.contextmanager import ContextManager
from keep.providers.models.provider_config import ProviderConfig
from keep.providers.pagertree_provider.pagertree_provider import PagertreeProvider


def test_timeouted_workflows_error_is_logged_with_its_message(monkeypatch, caplog):
    """The extra argument must be formatted into the message, not break the log call."""
    session = MagicMock()
    session.__enter__.return_value = session
    session.exec.side_effect = RuntimeError("db is down")
    monkeypatch.setattr(db_module, "Session", MagicMock(return_value=session))

    with caplog.at_level(logging.ERROR):
        db_module.get_timeouted_workflow_exections()

    messages = [r.getMessage() for r in caplog.records if r.levelno == logging.ERROR]
    assert any(
        "Failed to get timeouted workflows" in m and "db is down" in m for m in messages
    )


@pytest.mark.parametrize("method", ["__send_alert", "__send_incident"])
def test_pagertree_success_log_includes_response(monkeypatch, caplog, method):
    provider = PagertreeProvider(
        ContextManager(tenant_id="t", workflow_id="w"),
        "pt",
        ProviderConfig(authentication={"api_token": "token"}),
    )
    response = MagicMock(ok=True, status_code=201)
    response.json.return_value = {"id": "abc123"}
    monkeypatch.setattr(
        "keep.providers.pagertree_provider.pagertree_provider.requests.post",
        MagicMock(return_value=response),
    )
    send = getattr(provider, f"_PagertreeProvider{method}")
    ids = dict(
        destination_team_ids=[],
        destination_router_ids=[],
        destination_account_user_ids=[],
    )
    if method == "__send_alert":
        args = dict(title="t", description="d", urgency="low", status="open", **ids)
    else:
        args = dict(
            title="t",
            incident_severity="SEV-1",
            incident_message="m",
            urgency="low",
            **ids,
        )
    with caplog.at_level(logging.INFO):
        send(**args)

    messages = [r.getMessage() for r in caplog.records]
    assert any("created successfully" in m and "abc123" in m for m in messages)
