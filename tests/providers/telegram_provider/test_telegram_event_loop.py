"""TelegramProvider._notify must close the event loop it creates (#6985)."""

import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from keep.contextmanager.contextmanager import ContextManager
from keep.exceptions.provider_exception import ProviderException
from keep.providers.models.provider_config import ProviderConfig
from keep.providers.telegram_provider.telegram_provider import TelegramProvider


@pytest.fixture
def telegram_provider():
    context_manager = ContextManager(
        tenant_id="test-tenant", workflow_id="test-workflow"
    )
    config = ProviderConfig(
        id="telegram-test",
        description="Telegram Output Provider",
        authentication={"bot_token": "123456:test-token"},
    )
    return TelegramProvider(context_manager, provider_id="telegram-test", config=config)


@pytest.fixture
def created_loops():
    """Record every event loop created by asyncio.new_event_loop()."""
    loops = []
    real_new_event_loop = asyncio.new_event_loop

    def tracking_new_event_loop():
        loop = real_new_event_loop()
        loops.append(loop)
        return loop

    with patch("asyncio.new_event_loop", side_effect=tracking_new_event_loop):
        yield loops
    for loop in loops:
        if not loop.is_closed():
            loop.close()


def _mock_bot(send_message):
    bot = MagicMock()
    bot.send_message = send_message
    return bot


def test_notify_closes_event_loop(telegram_provider, created_loops):
    bot = _mock_bot(AsyncMock(return_value=None))
    with patch(
        "keep.providers.telegram_provider.telegram_provider.telegram.Bot",
        return_value=bot,
    ):
        telegram_provider.notify(chat_id="1", message="hello")

    bot.send_message.assert_awaited_once()
    assert len(created_loops) == 1
    assert created_loops[0].is_closed()


def test_notify_closes_event_loop_on_error(telegram_provider, created_loops):
    bot = _mock_bot(AsyncMock(side_effect=RuntimeError("boom")))
    with patch(
        "keep.providers.telegram_provider.telegram_provider.telegram.Bot",
        return_value=bot,
    ):
        with pytest.raises(ProviderException):
            telegram_provider.notify(chat_id="1", message="hello")

    assert len(created_loops) == 1
    assert created_loops[0].is_closed()
