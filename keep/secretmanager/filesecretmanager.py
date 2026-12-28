import json
import os

from keep.secretmanager.secretmanager import BaseSecretManager


class FileSecretManager(BaseSecretManager):
    def __init__(self, context_manager, **kwargs):
        super().__init__(context_manager)
        self.directory = os.environ.get("SECRET_MANAGER_DIRECTORY", "./")

    def _resolve_secret_path(self, secret_name: str) -> str:
        if not secret_name or "\x00" in secret_name:
            raise ValueError(f"Invalid secret name: {secret_name!r}")
        base_dir = os.path.realpath(self.directory)
        target_path = os.path.realpath(os.path.join(base_dir, secret_name))
        try:
            common = os.path.commonpath([base_dir, target_path])
        except ValueError as exc:
            raise ValueError(
                f"Invalid secret name {secret_name!r}: path escapes secret manager directory"
            ) from exc
        if common != base_dir or target_path == base_dir:
            raise ValueError(
                f"Invalid secret name {secret_name!r}: path escapes secret manager directory"
            )
        return target_path

    def read_secret(self, secret_name: str, is_json: bool = False) -> str | dict:
        path = self._resolve_secret_path(secret_name)
        self.logger.debug(f"Reading {path}", extra={"is_json": is_json})
        with open(path, "r") as f:
            file_data = f.read()
        if is_json:
            return json.loads(file_data)
        self.logger.debug(f"Read {path}", extra={"is_json": is_json})
        return file_data

    def write_secret(self, secret_name: str, secret_value: str) -> None:
        path = self._resolve_secret_path(secret_name)
        # Create directory if not exist
        os.makedirs(self.directory, exist_ok=True)
        with open(path, "w") as f:
            self.logger.debug(f"Writing {secret_name}")
            try:
                f.write(secret_value)
            except Exception as e:
                self.logger.error(f"Error writing {secret_name}: {e}")
                raise
            self.logger.debug(f"Wrote {secret_name}")

    def delete_secret(self, secret_name: str) -> None:
        path = self._resolve_secret_path(secret_name)
        os.remove(path)
