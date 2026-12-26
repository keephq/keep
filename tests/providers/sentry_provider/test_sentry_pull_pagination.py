"""Tests for cursor pagination in the Sentry provider's pull (_get_alerts).

Sentry list endpoints return one page per request. The Link header marks the
next page with rel="next", results="true" and a cursor value, which the client
sends back as the cursor query parameter.
"""

from unittest.mock import MagicMock, patch

import pytest

from keep.contextmanager.contextmanager import ContextManager
from keep.providers.models.provider_config import ProviderConfig
from keep.providers.sentry_provider.sentry_provider import SentryProvider

API = "https://sentry.io/api/0"
GET = "keep.providers.sentry_provider.sentry_provider.requests.get"


def _provider(project_slug=None) -> SentryProvider:
    authentication = {"api_key": "token", "organization_slug": "acme"}
    if project_slug:
        authentication["project_slug"] = project_slug
    config = ProviderConfig(
        description="Sentry Provider", authentication=authentication
    )
    return SentryProvider(ContextManager(tenant_id="test"), "sentry-test", config)


def _page(items, next_cursor=None, ok=True, next_url="https://ignored"):
    response = MagicMock()
    response.ok = ok
    response.json.return_value = items
    # requests exposes the parsed Link header as response.links
    response.links = {
        "next": {
            "url": next_url,
            "rel": "next",
            "results": "true" if next_cursor else "false",
            "cursor": next_cursor or "0:0:0",
        }
    }
    return response


def _event(event_id: str, group_id: str) -> dict:
    return {
        "id": event_id,
        "groupID": group_id,
        "title": f"event {event_id}",
        "dateCreated": "2026-12-01T10:00:00+00:00",
        "tags": [{"key": "level", "value": "error"}],
    }


def _router(pages: dict):
    """Fake requests.get serving pages by (url, cursor) and recording each call."""
    calls = []

    def fake_get(url, headers=None, params=None, timeout=None, **kwargs):
        cursor = (params or {}).get("cursor")
        calls.append((url, cursor))
        return pages[(url, cursor)]

    return fake_get, calls


def test_single_project_follows_next_cursor_for_events_and_issues():
    events_url = f"{API}/projects/acme/web/events/"
    issues_url = f"{API}/projects/acme/web/issues/?query=*"
    fake_get, calls = _router(
        {
            (events_url, None): _page([_event("e1", "g1")], next_cursor="0:100:0"),
            (events_url, "0:100:0"): _page([_event("e2", "g2")]),
            (issues_url, None): _page(
                [{"id": "g1", "status": "unresolved"}], next_cursor="0:100:0"
            ),
            (issues_url, "0:100:0"): _page([{"id": "g2", "status": "resolved"}]),
        }
    )
    provider = _provider(project_slug="web")
    with patch(GET, fake_get):
        alerts = provider._get_alerts()

    assert sorted(a.id for a in alerts) == ["e1", "e2"]
    # the event on page 2 is matched to the issue on page 2
    status_by_id = {a.id: a.status for a in alerts}
    assert status_by_id["e2"] == "resolved"
    assert status_by_id["e1"] == "firing"
    assert calls.count((events_url, "0:100:0")) == 1
    assert calls.count((issues_url, "0:100:0")) == 1


def test_all_projects_mode_paginates_the_project_list():
    projects_url = f"{API}/projects/"
    fake_get, _ = _router(
        {
            (projects_url, None): _page([{"slug": "a"}], next_cursor="0:100:0"),
            (projects_url, "0:100:0"): _page([{"slug": "b"}]),
            (f"{API}/projects/acme/a/events/", None): _page([_event("ea", "ga")]),
            (f"{API}/projects/acme/a/issues/?query=*", None): _page([]),
            (f"{API}/projects/acme/b/events/", None): _page([_event("eb", "gb")]),
            (f"{API}/projects/acme/b/issues/?query=*", None): _page([]),
        }
    )
    provider = _provider()
    with patch(GET, fake_get):
        alerts = provider._get_alerts()

    assert {a.project for a in alerts} == {"a", "b"}


def test_next_page_is_requested_from_the_configured_api_only():
    events_url = f"{API}/projects/acme/web/events/"
    issues_url = f"{API}/projects/acme/web/issues/?query=*"
    fake_get, calls = _router(
        {
            (events_url, None): _page(
                [_event("e1", "g1")],
                next_cursor="0:100:0",
                next_url="https://elsewhere.example/steal",
            ),
            (events_url, "0:100:0"): _page([]),
            (issues_url, None): _page([]),
        }
    )
    provider = _provider(project_slug="web")
    with patch(GET, fake_get):
        provider._get_alerts()

    assert all(url.startswith(API) for url, _ in calls)


def test_stops_at_page_limit_and_logs_a_warning():
    issues_url = f"{API}/projects/acme/web/issues/?query=*"

    def endless_events(url, headers=None, params=None, timeout=None, **kwargs):
        if url == issues_url:
            return _page([])
        n = int((params or {}).get("cursor", "0:0:0").split(":")[1])
        return _page([_event(f"e{n}", f"g{n}")], next_cursor=f"0:{n + 1}:0")

    provider = _provider(project_slug="web")
    with patch(GET, MagicMock(side_effect=endless_events)) as get, patch.object(
        provider.logger, "warning"
    ) as warning:
        alerts = provider._get_alerts()

    events_calls = [c for c in get.call_args_list if "/events/" in c.args[0]]
    assert len(events_calls) == SentryProvider.MAX_PAGES
    assert len(alerts) == SentryProvider.MAX_PAGES
    assert any("page limit" in str(c.args[0]) for c in warning.call_args_list)


def test_failed_project_is_skipped_in_all_projects_mode():
    projects_url = f"{API}/projects/"
    fake_get, _ = _router(
        {
            (projects_url, None): _page([{"slug": "broken"}, {"slug": "ok"}]),
            (f"{API}/projects/acme/broken/events/", None): _page(
                {"detail": "forbidden"}, ok=False
            ),
            (f"{API}/projects/acme/ok/events/", None): _page([_event("e1", "g1")]),
            (f"{API}/projects/acme/ok/issues/?query=*", None): _page([]),
        }
    )
    provider = _provider()
    with patch(GET, fake_get):
        alerts = provider._get_alerts()

    assert [a.id for a in alerts] == ["e1"]


def test_failed_event_page_raises_in_single_project_mode():
    events_url = f"{API}/projects/acme/web/events/"
    fake_get, _ = _router(
        {
            (events_url, None): _page([_event("e1", "g1")], next_cursor="0:100:0"),
            (events_url, "0:100:0"): _page({"detail": "rate limited"}, ok=False),
        }
    )
    provider = _provider(project_slug="web")
    with patch(GET, fake_get), pytest.raises(Exception):
        provider._get_alerts()
