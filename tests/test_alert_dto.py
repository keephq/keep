import hashlib
from datetime import datetime, timedelta, timezone

import freezegun
import pytest

from keep.api.models.alert import AlertDto, AlertSeverity, AlertStatus
from tests.fixtures.client import client, test_app  # noqa


def create_basic_alert(name, last_received, **kwargs):
    """Helper function to create AlertDto with minimal fields"""
    return AlertDto(name=name, lastReceived=last_received, **kwargs)


def test_alert_dto_fingerprint_none():
    name = "Alert name"
    alert_dto = AlertDto(
        id="1234",
        name=name,
        status="firing",
        lastReceived="2021-01-01T00:00:00.000Z",
        environment="production",
        isDuplicate=False,
        duplicateReason=None,
        service="backend",
        source=["keep"],
        message="Alert message",
        description="Alert description",
        severity="critical",
        pushed=True,
        event_id="1234",
        url="https://www.google.com/search?q=open+source+alert+management",
    )
    assert alert_dto.fingerprint == hashlib.sha256(name.encode()).hexdigest()


def test_alert_dto_basic_iso_timestamp():
    """Test with standard ISO timestamp"""
    alert = create_basic_alert(
        name="Test Alert", last_received="2024-02-15T12:34:56.789Z"
    )
    assert alert.lastReceived == "2024-02-15T12:34:56.789Z"
    assert alert.fingerprint == hashlib.sha256("Test Alert".encode()).hexdigest()


def test_alert_dto_unix_timestamp():
    """Test with UNIX timestamp"""
    alert = create_basic_alert(name="Unix Alert", last_received="1739550225.735604345Z")
    # The expected ISO format for this Unix timestamp
    assert alert.lastReceived.endswith("Z")
    assert alert.fingerprint == hashlib.sha256("Unix Alert".encode()).hexdigest()


def test_alert_dto_unix_timestamp_no_z():
    """Test with UNIX timestamp without Z suffix"""
    alert = create_basic_alert(
        name="Unix Alert No Z", last_received="1739550225.735604345"
    )
    assert alert.lastReceived.endswith("Z")
    assert alert.fingerprint == hashlib.sha256("Unix Alert No Z".encode()).hexdigest()


def test_alert_dto_empty_timestamp():
    """Test with empty timestamp (should use current time)"""
    alert = create_basic_alert(name="Current Time Alert", last_received=None)
    # Verify it's in ISO format and ends with Z
    assert alert.lastReceived.endswith("Z")
    assert "T" in alert.lastReceived
    assert (
        alert.fingerprint == hashlib.sha256("Current Time Alert".encode()).hexdigest()
    )


def test_alert_dto_invalid_timestamp():
    """Test with invalid timestamp format"""
    with pytest.raises(ValueError, match="Invalid date format:"):
        create_basic_alert(name="Invalid Time Alert", last_received="not-a-timestamp")


def test_alert_dto_different_timezone():
    """Test with non-UTC timezone"""
    alert = create_basic_alert(
        name="Timezone Alert", last_received="2024-02-15T12:34:56.789+05:00"
    )
    # Should be converted to UTC
    assert alert.lastReceived.endswith("Z")
    assert alert.fingerprint == hashlib.sha256("Timezone Alert".encode()).hexdigest()


def test_alert_dto_microsecond_precision():
    """Test timestamp with different microsecond precision"""
    alert = create_basic_alert(
        name="Precision Alert", last_received="1739550225.735604"  # Less precision
    )
    assert alert.lastReceived.endswith("Z")
    assert "." in alert.lastReceived  # Should still include milliseconds
    assert alert.fingerprint == hashlib.sha256("Precision Alert".encode()).hexdigest()


def test_alert_dto_additional_formats():
    """Test various additional timestamp formats"""
    test_cases = [
        # Unix timestamps with different precisions
        ("1739550225", "Unix Integer"),  # Integer timestamp
        ("1739550225.0", "Unix Float"),  # Float with no decimal
        ("1739550225.7", "Unix Single Decimal"),  # Single decimal
        ("1739550225.73560434599999", "Unix Long Decimal"),  # Extra long decimal
        # ISO formats with different precisions
        ("2024-02-15T12:34:56Z", "ISO No Milliseconds"),  # No milliseconds
        (
            "2024-02-15T12:34:56.1Z",
            "ISO Single Millisecond",
        ),  # Single digit millisecond
        ("2024-02-15T12:34:56.12Z", "ISO Two Milliseconds"),  # Two digit millisecond
        ("2024-02-15T12:34:56.123456789Z", "ISO Microseconds"),  # Extra precision
        # Different timezone formats
        ("2024-02-15T12:34:56.789+00:00", "UTC Explicit"),  # Explicit UTC
        ("2024-02-15T12:34:56.789-00:00", "UTC Negative"),  # Negative UTC
        ("2024-02-15T12:34:56.789+14:00", "UTC Edge Plus"),  # UTC+14 (furthest ahead)
        ("2024-02-15T12:34:56.789-12:00", "UTC Edge Minus"),  # UTC-12 (furthest behind)
        # Edge cases
        ("1739550225.000000000Z", "Unix All Zeros"),  # All zero decimals
        ("1739550225.999999999Z", "Unix All Nines"),  # All nine decimals
        ("2024-02-29T23:59:59.999Z", "Leap Year"),  # Leap year edge
        ("2024-12-31T23:59:59.999Z", "Year End"),  # Year end
        ("2024-01-01T00:00:00.000Z", "Year Start"),  # Year start
        # Special cases
        ("2024-02-15 12:34:56.789Z", "Space Separator"),  # Space instead of T
        ("2024-02-15T12:34:56.789", "No Z"),  # Missing Z
    ]

    for timestamp, name in test_cases:
        try:
            alert = create_basic_alert(name=name, last_received=timestamp)
            # Verify basic format requirements
            assert alert.lastReceived.endswith("Z")
            assert "T" in alert.lastReceived
            assert alert.fingerprint == hashlib.sha256(name.encode()).hexdigest()
        except ValueError as e:
            pytest.fail(
                f"Failed to parse timestamp {timestamp} for case {name}: {str(e)}"
            )


def test_alert_dto_invalid_timestamps():
    """Test various invalid timestamp formats"""
    invalid_cases = [
        "not-a-timestamp",  # Completely invalid
        "2024-13-15T12:34:56.789Z",  # Invalid month
        "2024-02-30T12:34:56.789Z",  # Invalid day
        "2024-02-15T25:34:56.789Z",  # Invalid hour
        "2024-02-15T12:60:56.789Z",  # Invalid minute
        "2024-02-15T12:34:61.789Z",  # Invalid second
        "1739550225.ABCZ",  # Invalid decimal
        "2024-02-15T12:34:56.789+",  # Incomplete timezone
        "2024-02-15T12:34:56.789+00:",  # Malformed timezone
    ]

    for timestamp in invalid_cases:
        with pytest.raises(ValueError, match="Invalid date format:|Out of range"):
            try:
                create_basic_alert(name="Invalid Format Test", last_received=timestamp)
            except ValueError:
                raise
            # if no error, fail the test
            pytest.fail(f"Expected ValueError for timestamp {timestamp}")


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        (
            "https://www.google.com/search?q=%E9%93%B6%E6%B2%B3",
            "https://www.google.com/search?q=%E9%93%B6%E6%B2%B3",
        ),
        (
            "https://wazuh.example/#/agents?name=production%20server",
            "https://wazuh.example/#/agents?name=production%20server",
        ),
        (
            "https://platform.keephq.dev?alertId=service a<->service b",
            "https://platform.keephq.dev?alertId=service%20a%3C-%3Eservice%20b",
        ),
        (
            " example.com/progress/100% complete ",
            "https://example.com/progress/100%25%20complete",
        ),
        (
            "https://example.com/银河",
            "https://example.com/%E9%93%B6%E6%B2%B3",
        ),
        (
            "https://example.com/%2/%GG",
            "https://example.com/%252/%25GG",
        ),
    ],
)
def test_alert_dto_url_encoding_is_idempotent(url, expected):
    alert = create_basic_alert(
        name="Test Alert", last_received="1970-01-01T00:00:00.000Z", url=url
    )
    reconstructed_alert = create_basic_alert(
        name="Test Alert",
        last_received="1970-01-01T00:00:00.000Z",
        url=str(alert.url),
    )

    assert str(alert.url) == expected
    assert str(reconstructed_alert.url) == expected


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_alert_started_at(db_session, create_alert, client, test_app):
    dt = datetime.utcnow()
    dt2 = dt + timedelta(hours=1)
    create_alert(
        "Something went wrong",
        AlertStatus.FIRING,
        dt,
        {"severity": AlertSeverity.CRITICAL.value},
    )

    alerts = client.get("/alerts", headers={"x-api-key": "some-api-key"}).json()

    assert len(alerts) == 1
    assert alerts[0]["fingerprint"] == "Something went wrong"
    assert alerts[0]["startedAt"] == dt.isoformat(sep=" ")

    create_alert(
        "Something went wrong again",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.CRITICAL.value, "startedAt": dt2.isoformat()},
    )

    alerts = client.get("/alerts", headers={"x-api-key": "some-api-key"}).json()

    assert len(alerts) == 2
    assert alerts[0]["fingerprint"] == "Something went wrong again"
    assert alerts[0]["startedAt"] == dt2.isoformat()


def test_alert_dismiss_until_expiry():
    """Test that an alert becomes un-dismissed after the dismissUntil time is reached"""
    # Create a fixed reference time
    now = datetime.now(tz=timezone.utc)
    dismiss_until = now + timedelta(minutes=1)
    dismiss_until_str = dismiss_until.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"

    # Create alert with dismiss until 1 minute in the future
    alert = create_basic_alert(
        name="Dismiss Until Test",
        last_received="2024-01-01T00:00:00.000Z",
        dismissed=True,
        dismissUntil=dismiss_until_str,
    )

    # At current time, the alert should still be dismissed
    with freezegun.freeze_time(now):
        revalidated_alert = AlertDto(**alert.dict())
        assert revalidated_alert.dismissed is True

    # Advance time by 2 minutes (past the dismissUntil time)
    with freezegun.freeze_time(now + timedelta(minutes=2)):
        revalidated_alert = AlertDto(**alert.dict())
        assert revalidated_alert.dismissed is False


def test_alert_dismiss_forever():
    """Test that an alert with dismissUntil='forever' remains dismissed"""
    alert = create_basic_alert(
        name="Dismiss Forever Test",
        last_received="2024-01-01T00:00:00.000Z",
        dismissed=True,
        dismissUntil="forever",
    )

    # At current time, the alert should be dismissed
    now = datetime.now(tz=timezone.utc)

    # At current time, the alert should still be dismissed
    with freezegun.freeze_time(now):
        revalidated_alert = AlertDto(**alert.dict())
        assert revalidated_alert.dismissed is True

    # Advance time by 1 year (should still be dismissed)
    with freezegun.freeze_time(now + timedelta(days=365)):
        revalidated_alert = AlertDto(**alert.dict())
        assert revalidated_alert.dismissed is True


def test_alert_dto_environment_default_is_none():
    """environment should default to None, not a literal string like 'undefined'."""
    alert = create_basic_alert(
        name="Env Default Test",
        last_received="2024-01-01T00:00:00.000Z",
    )
    assert alert.environment is None


def test_alert_dto_environment_explicit_value():
    """Explicitly set environment should be preserved."""
    alert = create_basic_alert(
        name="Env Explicit Test",
        last_received="2024-01-01T00:00:00.000Z",
        environment="production",
    )
    assert alert.environment == "production"


def test_alert_dto_assignee_is_found_when_last_received_has_a_utc_offset():
    # Assignees are keyed by the normalized form of lastReceived (".000Z"),
    # the same form enrichment_helpers.javascript_iso_format produces.
    alert_dto = AlertDto(
        id="1234",
        name="Alert name",
        status="firing",
        lastReceived="2021-01-01T00:00:00+00:00",
        source=["keep"],
        assignees={"2021-01-01T00:00:00.000Z": "user@example.com"},
    )

    assert alert_dto.assignee == "user@example.com"
