import numpy as np
import pytest

from stagekit import Select
from stagekit import Slider
from stagekit import Time
from stagekit import Toggle
from stagekit import Track
from stagekit import computed
from stagekit.params import param_from_wire


def test_slider_defaults_and_range():
    s = Slider("rise", 0.5, 2.0)
    assert s.value == 0.5
    assert s.step == pytest.approx(0.015)
    with pytest.raises(ValueError, match=r"in \[0.5, 2.0\]"):
        Slider("rise", 0.5, 2.0, value=3)
    with pytest.raises(ValueError, match="min must be < max"):
        Slider("rise", 2, 1)


def test_param_names_are_identifiers():
    with pytest.raises(ValueError, match="identifier"):
        Slider("my-rise", 0, 1)


def test_select_and_toggle():
    mode = Select("mode", ["a", "b"], value="b")
    assert mode.coordinate("b") == 1.0
    with pytest.raises(ValueError, match=r"one of \['a', 'b'\]"):
        mode.check_value("c")
    flag = Toggle("flag")
    assert flag.coordinate(True) == 1.0
    with pytest.raises(TypeError):
        flag.check_value(1)


def test_time():
    t = Time("t", frames=5, fps=2)
    assert t.end == 4 and t.duration == 2.0
    assert t.check_value(2.5) == 2.5
    with pytest.raises(ValueError, match=r"\[0, 4\]"):
        t.check_value(5)


@pytest.mark.parametrize(
    "param",
    [
        Slider("a", 0, 1, value=0.5, step=0.1, label="A"),
        Toggle("b", True),
        Select("c", [1, 2, 3], 2),
        Time("d", 10, 5, 3, True),
    ],
)
def test_param_wire_round_trip(param):
    again = param_from_wire(param.name, param.to_wire())
    assert again.to_wire() == param.to_wire()
    assert type(param).__from_data__(param.__data__).__data__ == param.__data__


def test_track_defaults_and_sampling():
    t = Time("t", frames=3)
    track = Track(t, np.array([0.0, 1.0, 4.0]))
    assert track.at == [0.0, 1.0, 2.0]
    assert float(track.sample(0.5)) == pytest.approx(0.5)
    assert float(track.sample(2)) == 4.0
    step = Track(t, ["a", "b", "c"], interp="step")
    assert step.sample(1.9) == "b"
    s = Slider("s", 0, 10)
    assert Track(s, [0.0, 1.0]).at == [0.0, 10.0]


def test_track_errors_list_choices():
    t = Time("t", frames=3)
    with pytest.raises(ValueError, match="'linear', 'step', 'screw'"):
        Track(t, [1, 2, 3], interp="cubic")
    with pytest.raises(ValueError, match="3 frames"):
        Track(t, [1, 2])
    with pytest.raises(ValueError, match="interp='step'"):
        Track(t, ["a", "b", "c"])
    with pytest.raises(ValueError, match="screw"):
        Track(t, np.zeros((3, 2)), interp="screw")
    with pytest.raises(ValueError, match="strictly increasing"):
        Track(t, [1, 2, 3], at=[0, 2, 1])


def test_computed_binds_and_checks_arguments():
    rise = Slider("rise", 0.5, 2.0, value=1.0)
    c = computed(lambda rise, n=2: rise * n, rise=rise)
    assert c() == 2.0
    assert c(rise=1.5) == 3.0
    assert c.param_names == ["rise"]
    with pytest.raises(TypeError, match="no argument 'span'"):
        computed(lambda rise: rise, rise=rise, span=3)
    with pytest.raises(TypeError, match="missing: n"):
        computed(lambda rise, n: rise, rise=rise)
    with pytest.raises(TypeError, match="at least one argument to a Param"):
        computed(lambda n: n, n=3)


def test_track_sample_matches_the_browser():
    """Python's Track.sample is the browser's reference: the shared cases are up to date and exact."""
    import json

    import make_fixtures
    from conftest import FIXTURES

    on_disk = json.loads((FIXTURES / "frames" / "track_cases.json").read_text())
    assert on_disk == json.loads(json.dumps(make_fixtures.build_track_cases())), "run tests/make_fixtures.py"
    r = Slider("r", 0, 1)
    # lists of different lengths are not interpolated (the browser steps); integers round half up
    assert Track(r, [[0, 1], [10, 11, 12]]).sample(0.5) == [0, 1]
    ints = Track(r, np.array([[0, 1], [3, 4]], dtype=np.int64)).sample(0.5)
    assert ints.dtype == np.int32 and ints.tolist() == [2, 3]
    assert Track(r, np.array([0.0, 1.0])).sample(0.25).shape == ()
    assert Track(r, ["#000000", "#ffffff"]).sample(0.5) == "#808080"
