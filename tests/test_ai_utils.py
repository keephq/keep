import json
import runpy
from uuid import uuid4

import httpx
import pytest
from openai import OpenAI

from keep.api import consts
from keep.api.bl import ai_suggestion_bl, incident_reports
from keep.api.bl.ai_suggestion_bl import AISuggestionBl
from keep.api.bl.incident_reports import IncidentReportsBl
from keep.api.models.incident import IncidentDto
from keep.api.utils.ai_utils import (
    get_ai_temperature_kwargs,
    is_ai_temperature_disabled,
)

NO_REASONING = {"temperature": 0.2, "extra_body": {"reasoning_effort": "none"}}


def _gpt_6_luna_client(requests: list[dict]) -> OpenAI:
    """A real client whose transport accepts what OpenAI documents for gpt-6-luna."""

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        requests.append(body)
        if body["model"] != "gpt-6-luna":
            return httpx.Response(404, json={"error": {"code": "model_not_found"}})
        if "temperature" in body and body.get("reasoning_effort") != "none":
            return httpx.Response(400, json={"error": {"param": "temperature"}})
        message = {"role": "assistant", "content": '{"most_frequent_reasons": {}}'}
        choice = {"index": 0, "finish_reason": "stop", "message": message}
        return httpx.Response(200, json={"id": "x", "choices": [choice]})

    return OpenAI(
        api_key="test",
        max_retries=0,
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )


@pytest.fixture
def default_env(monkeypatch):
    monkeypatch.delenv("KEEP_AI_DISABLE_TEMPERATURE", raising=False)
    monkeypatch.delenv("OPENAI_BASE_URL", raising=False)
    monkeypatch.delenv("OPENAI_MODEL_NAME", raising=False)
    # The constant is read at import time, maybe with another model in the environment.
    default_model = runpy.run_path(consts.__file__)["OPENAI_MODEL_NAME"]
    for module in (ai_suggestion_bl, incident_reports):
        monkeypatch.setattr(module, "OPENAI_MODEL_NAME", default_model)


def test_clustering_request_works_with_the_default_model(default_env):
    requests: list[dict] = []
    suggestion_bl = object.__new__(AISuggestionBl)
    suggestion_bl._client = _gpt_6_luna_client(requests)
    suggestion_bl._get_ai_completion("system", "user")
    assert requests[0]["temperature"] == 0.2
    assert requests[0]["reasoning_effort"] == "none"


def test_report_request_works_with_the_default_model(default_env):
    requests: list[dict] = []
    reports_bl = object.__new__(IncidentReportsBl)
    reports_bl._IncidentReportsBl__open_ai_client = _gpt_6_luna_client(requests)
    incident = IncidentDto(
        id=uuid4(),
        user_generated_name="Disk full",
        alerts_count=1,
        alert_sources=["grafana"],
        severity="critical",
        status="resolved",
        services=["db"],
        is_predicted=False,
        is_candidate=False,
        creation_time="2026-12-28T00:00:00Z",
    )
    report = reports_bl._IncidentReportsBl__calculate_report_in_openai([incident])
    assert report.most_frequent_reasons == {}
    assert requests[0]["temperature"] == 0.2
    assert requests[0]["reasoning_effort"] == "none"


@pytest.mark.parametrize(
    "model, base_url, expected",
    [
        ("gpt-6-luna", None, NO_REASONING),
        ("gpt-6-luna", "https://api.openai.com/v1", NO_REASONING),
        ("gpt-6-luna", "https://eu.api.openai.com/v1", NO_REASONING),
        ("gpt-6-luna", "http://localhost:4000", {}),
        ("gpt-6-luna", "https://api.openai.com.example/v1", {}),
        ("gpt-4o", None, {"temperature": 0.2}),
        ("gpt-4o", "http://localhost:4000", {"temperature": 0.2}),
    ],
)
def test_temperature_kwargs_depend_on_the_model_and_the_host(
    default_env, monkeypatch, model, base_url, expected
):
    if base_url:
        monkeypatch.setenv("OPENAI_BASE_URL", base_url)
    assert get_ai_temperature_kwargs(0.2, model) == expected


def test_temperature_included_by_default(monkeypatch):
    monkeypatch.delenv("KEEP_AI_DISABLE_TEMPERATURE", raising=False)
    assert is_ai_temperature_disabled() is False
    assert get_ai_temperature_kwargs() == {"temperature": 0.2}
    assert get_ai_temperature_kwargs(0.7) == {"temperature": 0.7}


@pytest.mark.parametrize("value", ["true", "True", "TRUE", " 1 ", "yes", "on"])
def test_temperature_omitted_when_disabled(monkeypatch, value):
    monkeypatch.setenv("KEEP_AI_DISABLE_TEMPERATURE", value)
    assert is_ai_temperature_disabled() is True
    assert get_ai_temperature_kwargs(0.2) == {}
    assert get_ai_temperature_kwargs(0.2, "gpt-6-luna") == {}


@pytest.mark.parametrize("value", ["false", "0", "no", "off", ""])
def test_temperature_kept_for_falsy_values(monkeypatch, value):
    monkeypatch.setenv("KEEP_AI_DISABLE_TEMPERATURE", value)
    assert is_ai_temperature_disabled() is False
    assert get_ai_temperature_kwargs(0.2) == {"temperature": 0.2}
