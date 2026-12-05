"""
Test the python provider's error messages
"""

import pytest

from keep.exceptions.provider_exception import ProviderException
from keep.providers.models.provider_config import ProviderConfig
from keep.providers.python_provider.python_provider import PythonProvider


@pytest.fixture
def python_provider(context_manager):
    return PythonProvider(
        context_manager, "python-test", ProviderConfig(authentication={})
    )


def test_evaluates_an_expression(python_provider):
    assert python_provider._query(code="1 + 1") == 2


def test_syntax_error_shows_the_failing_line(python_provider):
    with pytest.raises(ProviderException) as excinfo:
        python_provider._query(code="(1 +")

    message = str(excinfo.value)
    assert "SyntaxError in python step code at line 1" in message
    assert "(1 +" in message


def test_statements_explain_that_only_an_expression_is_supported(python_provider):
    with pytest.raises(ProviderException) as excinfo:
        python_provider._query(code="name = 'x'\nname")

    message = str(excinfo.value)
    assert "SyntaxError in python step code at line 1" in message
    assert "name = 'x'" in message
    assert "evaluates a single expression" in message


def test_runtime_error_names_the_exception(python_provider):
    with pytest.raises(ProviderException) as excinfo:
        python_provider._query(code="1 / 0")

    assert "ZeroDivisionError: division by zero" in str(excinfo.value)


def test_rendered_data_with_a_keep_host_name_is_not_parsed_as_a_function(
    python_provider, context_manager
):
    # A rendered step result can contain text such as a host name starting with
    # "keep."; it is data, not a keep.<function>() call.
    context_manager.steps_context = {
        "get-providers": {"results": {"url": "https://keep.kb.example.com (prod)"}}
    }

    result = python_provider._query(
        code="{{ steps.get-providers.results.url }}".join(['"', '"'])
    )

    assert result == "https://keep.kb.example.com (prod)"
