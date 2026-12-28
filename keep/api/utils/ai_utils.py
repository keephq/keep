import os
from urllib.parse import urlparse

_TRUTHY = {"1", "true", "yes", "on"}


def is_ai_temperature_disabled() -> bool:
    """Whether the ``temperature`` parameter should be omitted from AI requests.

    Controlled by the ``KEEP_AI_DISABLE_TEMPERATURE`` environment variable. Some
    models (e.g. OpenAI reasoning models) only accept the default temperature and
    reject any explicit value with a 400 error, so this allows opting out.
    """
    return os.environ.get("KEEP_AI_DISABLE_TEMPERATURE", "false").strip().lower() in _TRUTHY


def is_openai_gpt_6_luna(model: str) -> bool:
    """Whether the request goes to ``gpt-6-luna`` on OpenAI's own API.

    This reasoning model rejects ``max_tokens``, and accepts ``temperature`` only when
    ``reasoning_effort`` is ``none``. A proxy set with ``OPENAI_BASE_URL`` (e.g. LiteLLM)
    can serve any model under this name, and that model may reject ``reasoning_effort``.
    """
    base_url = os.environ.get("OPENAI_BASE_URL")
    host = (urlparse(base_url).hostname or "") if base_url else "api.openai.com"
    # Regional hosts look like eu.api.openai.com.
    return model == "gpt-6-luna" and f".{host}".endswith(".api.openai.com")


def get_ai_temperature_kwargs(temperature: float = 0.2, model: str = "") -> dict:
    """Return the ``temperature`` kwargs for an AI completion request.

    Returns an empty dict when temperature is disabled (see
    :func:`is_ai_temperature_disabled`), so the parameter is omitted entirely.
    """
    if is_ai_temperature_disabled():
        return {}
    if is_openai_gpt_6_luna(model):
        # The pinned openai package has no reasoning_effort argument.
        return {
            "temperature": temperature,
            "extra_body": {"reasoning_effort": "none"},
        }
    if model == "gpt-6-luna":
        # Behind a proxy, send neither: this works whatever model the proxy uses.
        return {}
    return {"temperature": temperature}
