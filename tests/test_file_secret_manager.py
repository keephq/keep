import os

import pytest

from keep.secretmanager.filesecretmanager import FileSecretManager


@pytest.fixture
def secret_env(tmp_path, monkeypatch):
    secrets_dir = tmp_path / "secrets"
    secrets_dir.mkdir()
    sibling_dir = tmp_path / "secrets_sibling"
    sibling_dir.mkdir()

    outside_file = tmp_path / "outside.txt"
    outside_file.write_text("outside-secret", encoding="utf-8")

    sibling_file = sibling_dir / "leak.txt"
    sibling_file.write_text("sibling-secret", encoding="utf-8")

    monkeypatch.setenv("SECRET_MANAGER_DIRECTORY", str(secrets_dir))
    manager = FileSecretManager(context_manager=None)
    return manager, secrets_dir, tmp_path, outside_file, sibling_file


def test_file_secret_manager_round_trip(secret_env):
    manager, secrets_dir, _, _, _ = secret_env

    manager.write_secret("tenant_provider_123", '{"api_key": "secret"}')
    assert (secrets_dir / "tenant_provider_123").exists()
    assert manager.read_secret("tenant_provider_123") == '{"api_key": "secret"}'
    assert manager.read_secret("tenant_provider_123", is_json=True) == {
        "api_key": "secret"
    }

    manager.delete_secret("tenant_provider_123")
    assert not (secrets_dir / "tenant_provider_123").exists()


@pytest.mark.parametrize(
    "bad_name",
    [
        "../outside.txt",
        "nested/../../outside.txt",
        "../secrets_sibling/leak.txt",
        "",
        ".",
        "./",
        "valid\x00name",
    ],
)
def test_file_secret_manager_rejects_traversal_and_invalid_names(secret_env, bad_name):
    manager, _, _, _, _ = secret_env

    with pytest.raises(ValueError):
        manager.read_secret(bad_name)
    with pytest.raises(ValueError):
        manager.write_secret(bad_name, "overwritten")
    with pytest.raises(ValueError):
        manager.delete_secret(bad_name)


def test_file_secret_manager_rejects_absolute_paths(secret_env):
    manager, _, _, outside_file, _ = secret_env
    abs_path = str(outside_file)

    with pytest.raises(ValueError):
        manager.read_secret(abs_path)
    with pytest.raises(ValueError):
        manager.write_secret(abs_path, "overwritten")
    with pytest.raises(ValueError):
        manager.delete_secret(abs_path)

    assert outside_file.read_text(encoding="utf-8") == "outside-secret"


def test_file_secret_manager_rejects_symlink_escape(secret_env):
    manager, secrets_dir, _, outside_file, _ = secret_env
    escape_link = secrets_dir / "escape_link"
    os.symlink(outside_file, escape_link)

    with pytest.raises(ValueError):
        manager.read_secret("escape_link")
    with pytest.raises(ValueError):
        manager.write_secret("escape_link", "overwritten")
    with pytest.raises(ValueError):
        manager.delete_secret("escape_link")

    assert outside_file.read_text(encoding="utf-8") == "outside-secret"
