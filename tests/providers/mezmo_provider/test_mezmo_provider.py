"""Tests for the Mezmo (LogDNA) webhook provider.

Mezmo sends alert payloads via webhook. The provider converts them into
Keep's AlertDto format, mapping severity (string + syslog numeric) and
resolving status from the resolved flag or ended_at timestamp.
"""

import pytest

from keep.api.models.alert import AlertDto, AlertSeverity, AlertStatus
from keep.providers.mezmo_provider.mezmo_provider import MezmoProvider


def _single_alert_payload(**overrides):
    alert = {
        "name": "Error Rate Spike",
        "description": "More than 100 errors in 5 minutes",
        "query": "level:error",
        "type": "presence",
        "lines": 127,
        "label": "production",
        "severity": "critical",
        "url": "https://app.mezmo.com/alert/12345",
        "triggered_at": "2026-03-29T10:00:00Z",
        "ended_at": None,
        "resolved": False,
    }
    alert.update(overrides)
    return {"account": "mycompany", "alerts": [alert]}


def _multi_alert_payload():
    return {
        "account": "testaccount",
        "alerts": [
            {
                "name": "High CPU",
                "severity": "warning",
                "triggered_at": "2026-04-01T12:00:00Z",
                "resolved": False,
            },
            {
                "name": "Disk Full",
                "severity": "critical",
                "triggered_at": "2026-04-01T12:05:00Z",
                "resolved": False,
            },
            {
                "name": "Old Alert Resolved",
                "severity": "error",
                "triggered_at": "2026-04-01T10:00:00Z",
                "resolved": True,
            },
        ],
    }


class TestSingleAlert:
    def test_basic_fields(self):
        result = MezmoProvider._format_alert(_single_alert_payload())

        assert isinstance(result, AlertDto)
        assert result.name == "Error Rate Spike"
        assert result.severity == AlertSeverity.CRITICAL
        assert result.status == AlertStatus.FIRING
        assert result.lastReceived == "2026-03-29T10:00:00Z"
        assert result.source == ["mezmo"]
        assert result.service == "production"

    def test_alert_id_format(self):
        result = MezmoProvider._format_alert(_single_alert_payload())

        assert result.id == "mezmo-mycompany-Error Rate Spike-2026-03-29T10:00:00Z"

    def test_description_includes_matched_lines(self):
        result = MezmoProvider._format_alert(_single_alert_payload())

        assert "[Matched lines: 127]" in result.description

    def test_description_without_lines(self):
        result = MezmoProvider._format_alert(_single_alert_payload(lines=None))

        assert "Matched lines" not in result.description
        assert result.description == "More than 100 errors in 5 minutes"

    def test_url_passed_through(self):
        result = MezmoProvider._format_alert(_single_alert_payload())

        assert str(result.url) == "https://app.mezmo.com/alert/12345"

    def test_labels_populated(self):
        result = MezmoProvider._format_alert(_single_alert_payload())

        assert result.labels["account"] == "mycompany"
        assert result.labels["query"] == "level:error"
        assert result.labels["alertType"] == "presence"
        assert result.labels["label"] == "production"


class TestStatusResolution:
    def test_active_alert(self):
        result = MezmoProvider._format_alert(
            _single_alert_payload(resolved=False, ended_at=None)
        )

        assert result.status == AlertStatus.FIRING

    def test_resolved_via_flag(self):
        result = MezmoProvider._format_alert(_single_alert_payload(resolved=True))

        assert result.status == AlertStatus.RESOLVED

    def test_resolved_via_ended_at(self):
        result = MezmoProvider._format_alert(
            _single_alert_payload(resolved=False, ended_at="2026-03-29T11:00:00Z")
        )

        assert result.status == AlertStatus.RESOLVED

    def test_resolved_caps_severity_to_info(self):
        result = MezmoProvider._format_alert(
            _single_alert_payload(resolved=True, severity="critical")
        )

        assert result.status == AlertStatus.RESOLVED
        assert result.severity == AlertSeverity.INFO

    def test_resolved_keeps_low_severity(self):
        result = MezmoProvider._format_alert(
            _single_alert_payload(resolved=True, severity="debug")
        )

        assert result.severity == AlertSeverity.LOW


class TestSeverityMapping:
    @pytest.mark.parametrize(
        "raw,expected",
        [
            ("critical", AlertSeverity.CRITICAL),
            ("fatal", AlertSeverity.CRITICAL),
            ("CRITICAL", AlertSeverity.CRITICAL),
            ("error", AlertSeverity.HIGH),
            ("warn", AlertSeverity.WARNING),
            ("warning", AlertSeverity.WARNING),
            ("info", AlertSeverity.INFO),
            ("debug", AlertSeverity.LOW),
            ("trace", AlertSeverity.LOW),
        ],
    )
    def test_string_severity(self, raw, expected):
        result = MezmoProvider._format_alert(
            _single_alert_payload(severity=raw, resolved=False)
        )

        assert result.severity == expected

    @pytest.mark.parametrize(
        "level,expected",
        [
            ("0", AlertSeverity.CRITICAL),
            ("1", AlertSeverity.CRITICAL),
            ("2", AlertSeverity.CRITICAL),
            ("3", AlertSeverity.HIGH),
            ("4", AlertSeverity.WARNING),
            ("5", AlertSeverity.INFO),
            ("6", AlertSeverity.INFO),
            ("7", AlertSeverity.LOW),
        ],
    )
    def test_syslog_numeric_severity(self, level, expected):
        result = MezmoProvider._format_alert(
            _single_alert_payload(severity=level, resolved=False)
        )

        assert result.severity == expected

    def test_unknown_severity_defaults_to_info(self):
        result = MezmoProvider._format_alert(_single_alert_payload(severity="banana"))

        assert result.severity == AlertSeverity.INFO

    def test_severity_from_level_field(self):
        payload = {
            "account": "test",
            "alerts": [
                {
                    "name": "Test",
                    "level": "error",
                    "triggered_at": "2026-01-01T00:00:00Z",
                    "resolved": False,
                }
            ],
        }

        result = MezmoProvider._format_alert(payload)

        assert result.severity == AlertSeverity.HIGH


class TestMultiAlert:
    def test_returns_list(self):
        result = MezmoProvider._format_alert(_multi_alert_payload())

        assert isinstance(result, list)
        assert len(result) == 3

    def test_each_alert_parsed(self):
        result = MezmoProvider._format_alert(_multi_alert_payload())
        names = [a.name for a in result]

        assert "High CPU" in names
        assert "Disk Full" in names
        assert "Old Alert Resolved" in names

    def test_mixed_statuses(self):
        result = MezmoProvider._format_alert(_multi_alert_payload())
        statuses = {a.name: a.status for a in result}

        assert statuses["High CPU"] == AlertStatus.FIRING
        assert statuses["Disk Full"] == AlertStatus.FIRING
        assert statuses["Old Alert Resolved"] == AlertStatus.RESOLVED

    def test_account_in_all_labels(self):
        result = MezmoProvider._format_alert(_multi_alert_payload())

        for alert in result:
            assert alert.labels["account"] == "testaccount"


class TestDefaults:
    def test_missing_name_defaults(self):
        payload = {
            "account": "test",
            "alerts": [{"triggered_at": "2026-01-01T00:00:00Z", "resolved": False}],
        }

        result = MezmoProvider._format_alert(payload)

        assert result.name == "Mezmo Alert"

    def test_missing_severity_defaults_to_info(self):
        payload = {
            "account": "test",
            "alerts": [
                {
                    "name": "Test",
                    "triggered_at": "2026-01-01T00:00:00Z",
                    "resolved": False,
                }
            ],
        }

        result = MezmoProvider._format_alert(payload)

        assert result.severity == AlertSeverity.INFO

    def test_flat_payload_without_alerts_key(self):
        payload = {
            "account": "flat",
            "name": "Flat Alert",
            "severity": "warning",
            "triggered_at": "2026-06-01T00:00:00Z",
            "resolved": False,
        }

        result = MezmoProvider._format_alert(payload)

        assert isinstance(result, AlertDto)
        assert result.name == "Flat Alert"
        assert result.severity == AlertSeverity.WARNING

    def test_none_description_with_lines(self):
        result = MezmoProvider._format_alert(
            _single_alert_payload(description=None, lines=42)
        )

        assert "[Matched lines: 42]" in result.description

    def test_service_falls_back_to_account(self):
        payload = {
            "account": "fallback-acct",
            "alerts": [
                {
                    "name": "No Label",
                    "triggered_at": "2026-01-01T00:00:00Z",
                    "resolved": False,
                }
            ],
        }

        result = MezmoProvider._format_alert(payload)

        assert result.service == "fallback-acct"

    def test_none_url_accepted(self):
        result = MezmoProvider._format_alert(_single_alert_payload(url=None))

        assert result.url is None
