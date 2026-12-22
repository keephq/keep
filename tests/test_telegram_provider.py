from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from keep.contextmanager.contextmanager import ContextManager
from keep.exceptions.provider_exception import ProviderException
from keep.providers.models.provider_config import ProviderConfig
from keep.providers.telegram_provider.telegram_provider import TelegramProvider


def _run_until_complete(coroutine):
    try:
        return coroutine.send(None)
    except StopIteration as result:
        return result.value


@pytest.fixture
def telegram_provider():
    context_manager = ContextManager(
        tenant_id="test-tenant", workflow_id="test-workflow"
    )
    config = ProviderConfig(
        description="Telegram Provider",
        authentication={"bot_token": "test-token"},
    )
    return TelegramProvider(
        context_manager, provider_id="telegram-test", config=config
    )


def _mock_loop():
    loop = MagicMock()
    loop.is_closed.return_value = False
    loop.create_task.side_effect = lambda coroutine: coroutine
    loop.run_until_complete.side_effect = _run_until_complete
    loop.shutdown_asyncgens = AsyncMock()
    return loop


def test_notify_closes_loop_after_successful_text_message(telegram_provider):
    events = []
    loop = _mock_loop()
    bot = MagicMock()
    bot.send_message = AsyncMock()
    bot.shutdown = AsyncMock(side_effect=lambda: _record_event(events, "shutdown"))

    with (
        patch(
            "keep.providers.telegram_provider.telegram_provider.asyncio.new_event_loop",
            return_value=loop,
        ),
        patch(
            "keep.providers.telegram_provider.telegram_provider.telegram.Bot",
            return_value=bot,
        ),
    ):
        loop.close.side_effect = lambda: _record_event(events, "close")
        telegram_provider._notify(chat_id="test-chat", message="Test alert")

    bot.send_message.assert_awaited_once_with(
        chat_id="test-chat",
        text="Test alert",
        reply_markup=None,
        parse_mode=None,
        message_thread_id=None,
    )
    bot.shutdown.assert_awaited_once()
    loop.close.assert_called_once()
    assert events == ["shutdown", "close"]


def test_notify_shuts_down_bot_and_closes_loop_when_sending_fails(
    telegram_provider,
):
    events = []
    loop = _mock_loop()
    bot = MagicMock()
    bot.send_message = AsyncMock(side_effect=RuntimeError("Telegram API failed"))
    bot.shutdown = AsyncMock(side_effect=lambda: _record_event(events, "shutdown"))

    with (
        patch(
            "keep.providers.telegram_provider.telegram_provider.asyncio.new_event_loop",
            return_value=loop,
        ),
        patch(
            "keep.providers.telegram_provider.telegram_provider.telegram.Bot",
            return_value=bot,
        ),
    ):
        loop.close.side_effect = lambda: _record_event(events, "close")
        with pytest.raises(ProviderException, match="Telegram API failed"):
            telegram_provider._notify(chat_id="test-chat", message="Test alert")

    bot.send_message.assert_awaited_once()
    bot.shutdown.assert_awaited_once()
    loop.close.assert_called_once()
    assert events == ["shutdown", "close"]


def _record_event(events, event):
    events.append(event)
