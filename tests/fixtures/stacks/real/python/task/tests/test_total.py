from orders.total import double


def test_double_zero():
    assert double(0) == 0


def test_double_task():
    assert double(2) == 4
