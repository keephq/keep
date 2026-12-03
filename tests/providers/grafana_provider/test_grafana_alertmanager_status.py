"""Tests for Alertmanager alert status detection in the Grafana pull path.

Alertmanager sets endsAt to a future refresh/expiry time on still-firing
alerts, so a non-zero endsAt alone must not mark an alert as resolved.
"""

from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

import pytest

from keep.api.models.alert import AlertStatus
from keep.contextmanager.contextmanager import ContextManager
from keep.providers.grafana_provider.grafana_provider import GrafanaProvider
from keep.providers.models.provider_config import ProviderConfig


def _ends_at(delta: timedelta, suffix: str = "Z", nanos: bool = False) -> str:
    moment = datetime.now(timezone.utc) + delta
    if suffix == "+00:00":
        return moment.isoformat()
    base = moment.strftime("%Y-%m-%dT%H:%M:%S.%f")
    if nanos:
        base += "14"
    return base + "Z"


def _alert(state: str = "active", ends_at=None) -> dict:
    alert = {"status": {"state": state}}
    if ends_at is not None:
        alert["endsAt"] = ends_at
    return alert


class TestGetAlertmanagerStatus:
    @pytest.mark.parametrize(
        "state, ends_at, expected",
        [
            pytest.param(
                "active",
                _ends_at(timedelta(hours=1)),
                AlertStatus.FIRING,
                id="future-endsat-is-firing",
            ),
            pytest.param(
                "active",
                _ends_at(timedelta(hours=-1)),
                AlertStatus.RESOLVED,
                id="past-endsat-is-resolved",
            ),
            pytest.param(
                "active",
                _ends_at(timedelta(hours=1), suffix="+00:00"),
                AlertStatus.FIRING,
                id="future-endsat-offset-suffix-is-firing",
            ),
            pytest.param(
                "active",
                _ends_at(timedelta(hours=-1), suffix="+00:00"),
                AlertStatus.RESOLVED,
                id="past-endsat-offset-suffix-is-resolved",
            ),
            pytest.param(
                "active",
                _ends_at(timedelta(hours=1), nanos=True),
                AlertStatus.FIRING,
                id="future-endsat-nanosecond-precision-is-firing",
            ),
            pytest.param(
                "active",
                _ends_at(timedelta(hours=-1), nanos=True),
                AlertStatus.RESOLVED,
                id="past-endsat-nanosecond-precision-is-resolved",
            ),
            pytest.param(
                "active",
                "0001-01-01T00:00:00Z",
                AlertStatus.FIRING,
                id="zero-timestamp-is-firing",
            ),
            pytest.param("active", None, AlertStatus.FIRING, id="missing-endsat"),
            pytest.param("active", "", AlertStatus.FIRING, id="empty-endsat"),
            pytest.param(
                "active",
                "not-a-timestamp",
                AlertStatus.FIRING,
                id="unparseable-endsat-is-firing",
            ),
            pytest.param(
                "suppressed",
                _ends_at(timedelta(hours=1)),
                AlertStatus.SUPPRESSED,
                id="suppressed-with-future-endsat",
            ),
            pytest.param(
                "suppressed",
                _ends_at(timedelta(hours=-1)),
                AlertStatus.SUPPRESSED,
                id="suppressed-with-past-endsat",
            ),
            pytest.param(
                "suppressed", None, AlertStatus.SUPPRESSED, id="suppressed-no-endsat"
            ),
        ],
    )
    def test_status(self, state, ends_at, expected):
        assert (
            GrafanaProvider._get_alertmanager_status(_alert(state, ends_at)) == expected
        )


def _build_provider() -> GrafanaProvider:
    config = ProviderConfig(
        description="Grafana Provider",
        authentication={"host": "https://grafana.example.com", "token": "t"},
    )
    return GrafanaProvider(ContextManager(tenant_id="test"), "grafana-test", config)


def _response(payload, ok=True, status_code=200):
    response = MagicMock()
    response.ok = ok
    response.status_code = status_code
    response.text = ""
    response.json = MagicMock(return_value=payload)
    return response


class TestGetAlertsAlertmanagerRegression:
    def test_firing_alert_with_future_endsat_stays_firing(self):
        provider = _build_provider()
        now = datetime.now(timezone.utc)
        am_alert = {
            "labels": {"alertname": "HighCPU", "severity": "critical"},
            "annotations": {"summary": "CPU is high"},
            "startsAt": (now - timedelta(hours=2)).isoformat(),
            "endsAt": (now + timedelta(minutes=15)).isoformat().replace("+00:00", "Z"),
            "fingerprint": "abc123",
            "status": {"state": "active"},
        }

        def fake_get(url, **kwargs):
            if "/api/alertmanager/grafana/api/v2/alerts" in url:
                return _response([am_alert])
            if "/api/v1/rules/history" in url:
                return _response({"data": {}})
            return _response({})

        with (
            patch.object(provider, "_get_alerts_datasource", return_value=[]),
            patch.object(provider, "_get_grafana_version", return_value="11.0.0"),
            patch("requests.get", side_effect=fake_get),
        ):
            alerts = provider._get_alerts()

        assert len(alerts) == 1
        assert alerts[0].name == "HighCPU"
        assert alerts[0].status == AlertStatus.FIRING.value
