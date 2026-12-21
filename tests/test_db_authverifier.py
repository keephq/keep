import jwt
import pytest
from fastapi import HTTPException

from keep.api.core.dependencies import SINGLE_TENANT_UUID
from keep.identitymanager.identity_managers.db.db_authverifier import DbAuthVerifier

SECRET = "a-test-secret-that-is-at-least-32-bytes"


def _token(secret: str) -> str:
    return jwt.encode(
        {"email": "admin", "tenant_id": SINGLE_TENANT_UUID, "role": "admin"},
        secret,
        algorithm="HS256",
    )


def test_rejects_tokens_when_jwt_secret_is_unset(monkeypatch):
    monkeypatch.delenv("KEEP_JWT_SECRET", raising=False)
    verifier = DbAuthVerifier()

    # A token signed with the old hardcoded fallback must not authenticate.
    with pytest.raises(HTTPException) as error:
        verifier._verify_bearer_token(_token("jwtsecret"))

    assert error.value.status_code == 401


def test_rejects_tokens_when_jwt_secret_is_empty(monkeypatch):
    monkeypatch.setenv("KEEP_JWT_SECRET", "")
    verifier = DbAuthVerifier()

    with pytest.raises(HTTPException) as error:
        verifier._verify_bearer_token(_token("jwtsecret"))

    assert error.value.status_code == 401


def test_accepts_tokens_signed_with_the_configured_secret(monkeypatch):
    monkeypatch.setenv("KEEP_JWT_SECRET", SECRET)
    verifier = DbAuthVerifier()

    entity = verifier._verify_bearer_token(_token(SECRET))

    assert entity.tenant_id == SINGLE_TENANT_UUID
    assert entity.email == "admin"


def test_rejects_tokens_signed_with_another_secret(monkeypatch):
    monkeypatch.setenv("KEEP_JWT_SECRET", SECRET)
    verifier = DbAuthVerifier()

    with pytest.raises(HTTPException) as error:
        verifier._verify_bearer_token(_token("jwtsecret"))

    assert error.value.status_code == 401
