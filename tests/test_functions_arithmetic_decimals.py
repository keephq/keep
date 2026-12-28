import pytest

from keep import functions
from keep.contextmanager.contextmanager import ContextManager
from keep.iohandler.iohandler import IOHandler


@pytest.mark.parametrize(
    "func, args, expected",
    [
        ("add", (1.5, 2), 3.5),
        ("add", ("12.50", "1"), 13.5),
        ("sub", ("5.5", 0.5), 5),
        ("mul", (2.5, 2), 5),
        ("div", ("7.5", "2.5"), 3),
        ("mod", (7.5, 2), 1.5),
        ("fdiv", ("7.5", 2), 3),
        ("exp", (2.0, "0.5"), 2.0**0.5),
    ],
)
def test_arithmetic_functions_accept_decimals(func, args, expected):
    assert getattr(functions, func)(*args) == pytest.approx(expected)


def test_arithmetic_functions_keep_integer_results():
    assert functions.add("1", "2") == 3 and isinstance(functions.add("1", "2"), int)
    assert functions.div(10, 3) == pytest.approx(3.3333333333333335)
    assert functions.div(100, 2, 5) == 10 and isinstance(functions.div(100, 2, 5), int)
    assert functions.mul("1", "2", "0") == 0


def test_arithmetic_with_decimal_template_value():
    context_manager = ContextManager(tenant_id="keep", workflow_id="1234")
    context_manager.event_context = {"firing_minutes": "12.50"}
    iohandler = IOHandler(context_manager)
    assert iohandler.render("keep.add({{ alert.firing_minutes }}, 1)") == "13.5"
    assert iohandler.render("keep.sub(5.5, 0.25)") == "5.25"
