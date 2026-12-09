def validate_mysql_cel_length(
    cel_query: str, *, dialect_name: str, max_length: int
) -> None:
    """Check a CEL field against its MySQL VARCHAR width before saving it."""
    if (
        dialect_name == "mysql"
        and isinstance(cel_query, str)
        and len(cel_query) > max_length
    ):
        raise ValueError(f"CEL must be at most {max_length} characters on MySQL")
