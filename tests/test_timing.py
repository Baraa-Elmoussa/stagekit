"""Timing (docs/contract.md section 5): stops, with / after chains, delays, effects, advance, loop, time, rehearsal."""

import copy
import json

import pytest

import stagekit as sk
from conftest import FIXTURES
from stagekit import validate_document
from stagekit.catalog import api_entry
from stagekit.document import hidden_elements
from stagekit.document import last_stop
from stagekit.document import schedule_conflicts
from stagekit.document import slide_stops
from stagekit.document import stop_schedule
from stagekit.document import stop_steps


def _texts(slide, *names):
    items = [sk.Text(n, name=n) for n in names]
    slide.add(*items)
    return items


# -- stops ---------------------------------------------------------------------------------------


def test_click_steps_are_stops_as_in_0_1():
    s = sk.Deck().slide()
    (a,) = _texts(s, "a")
    for value in (0.1, 0.2, 0.3):
        s.step(a.set(opacity=value))
    assert slide_stops(s) == [[], [0], [1], [2]]
    assert last_stop(s) == 3 == len(s.steps)
    assert [stop_steps(s, p) for p in range(4)] == [0, 1, 2, 3]


def test_with_and_after_steps_join_the_stop_before_them():
    s = sk.Deck().slide()
    a, b, c = _texts(s, "a", "b", "c")
    s.step(a.set(opacity=0.5), trigger="after")  # stop 0
    s.step(b.set(opacity=0.5), trigger="with")  # stop 0
    s.step(c.set(opacity=0.5))  # stop 1
    s.step(a.set(opacity=1.0), trigger="after", delay=0.5)  # stop 1
    s.step(b.set(opacity=1.0))  # stop 2
    assert slide_stops(s) == [[0, 1], [2, 3], [4]]
    assert last_stop(s) == 2 and stop_steps(s, 0) == 2 and stop_steps(s, 2) == 5
    wire = s.deck.document().data["slides"][0]
    assert slide_stops(wire) == slide_stops(s) and last_stop(wire) == 2
    with pytest.raises(ValueError, match=r"stop must be 0..2; got 3"):
        stop_steps(s, 3)


def test_schedule_of_a_stop():
    assert stop_schedule([("click", 0.5, 1.0), ("with", 0.25, 1.0), ("after", 0.0, 0.5), ("with", 0.0, 2.0)]) == [
        (0.5, 1.5),
        (0.75, 1.75),
        (1.75, 2.25),
        (1.75, 3.75),
    ]
    assert stop_schedule([]) == []
    # stop 0 has no click step: its first step starts at its delay whatever its trigger
    assert stop_schedule([("after", 0.3, 1.0)]) == [(0.3, 1.3)]


def test_conflicts_are_overlaps_on_one_key():
    schedule = [(0.0, 1.0), (1.0, 2.0), (0.5, 0.5), (0.0, 0.0)]
    keys = [["x"], ["x"], ["x"], ["y", "x"]]
    assert schedule_conflicts(schedule, keys) == [(0, 2, "x"), (0, 3, "x")]  # touching steps do not conflict


def test_overlapping_steps_on_one_key_are_refused():
    s = sk.Deck().slide("Chains")
    (a,) = _texts(s, "a")
    s.step(a.set(opacity=0.5), duration=1.0)
    with pytest.raises(ValueError, match=r"steps 1 and 2 of slide 'Chains' both play Text\('a'\) prop 'opacity' at"):
        s.step(a.set(opacity=0.2), trigger="with", delay=0.5)
    with pytest.raises(ValueError, match=r"give step 2 trigger='after' or a delay of at least 1 s"):
        s.step(a.set(opacity=0.2), trigger="with")
    assert len(s.steps) == 1  # a refused step is not added
    s.step(a.set(opacity=0.2), trigger="after")
    s.step(a.set(opacity=0.9), trigger="with", delay=0.6)  # after the previous one has ended
    t = sk.Time("t", frames=3)
    s.add(sk.Controls(t))
    s.step(t=2, duration=1.0)
    with pytest.raises(ValueError, match="both play param 't'"):
        s.step(t=0, trigger="with")


def test_trigger_and_delay_are_checked():
    s = sk.Deck().slide()
    (a,) = _texts(s, "a")
    with pytest.raises(ValueError, match="step trigger must be one of 'click', 'with', 'after'; got 'together'"):
        s.step(a.set(opacity=0.5), trigger="together")
    with pytest.raises(ValueError, match="step delay must be a number of seconds >= 0"):
        s.step(a.set(opacity=0.5), delay=-1)


# -- wire ----------------------------------------------------------------------------------------


def test_new_fields_are_written_only_when_used():
    deck = sk.Deck()
    s = deck.slide()
    (a,) = _texts(s, "a")
    s.step(a.set(opacity=0.5))
    data = deck.document().data
    assert "loop" not in data
    assert list(data["slides"][0]) == ["name", "title", "notes", "transition", "params", "root", "steps"]
    assert list(data["slides"][0]["steps"][0]) == ["set", "duration", "ease"]


def test_new_fields_on_the_wire_and_back():
    deck = sk.Deck("t", loop=True)
    s = deck.slide(advance=2.5, time=40)
    a, b = _texts(s, "a", "b")
    s.step(a.set(opacity=0.5), trigger="after", delay=0.25)
    s.step(b.enter("fly", side="left"), a.emphasize("pulse"), duration=0.8)
    data = deck.document().to_dict()
    assert data["loop"] is True
    slide = data["slides"][0]
    assert slide["advance"] == 2.5 and slide["time"] == 40.0
    first, second = slide["steps"]
    assert first["trigger"] == "after" and first["delay"] == 0.25 and "effects" not in first
    assert second["set"] == {} and "trigger" not in second
    assert second["effects"] == [
        {"element": "b", "kind": "enter", "effect": "fly", "side": "left"},
        {"element": "a", "kind": "emphasis", "effect": "pulse", "side": None},
    ]
    assert validate_document(data) == []
    again = sk.Deck.from_jsonstring(json.dumps(data))
    assert again.loop and again.slides[0].advance == 2.5 and again.__data__ == data


def test_slide_advance_and_time_are_checked():
    deck = sk.Deck()
    with pytest.raises(ValueError, match="slide advance must be a number of seconds >= 0 or None"):
        deck.slide(advance=-1)
    with pytest.raises(ValueError, match="slide time must be a number of seconds > 0 or None"):
        deck.slide(time=0)
    with pytest.raises(TypeError, match="Deck loop must be True or False"):
        sk.Deck(loop="yes")
    assert deck.slide(advance=0).advance == 0.0


# -- effects -------------------------------------------------------------------------------------


def test_effects_and_their_sides():
    a = sk.Text("a", name="a")
    assert a.enter().effect == "fade" and a.enter().side is None
    assert a.enter("fly").side == "bottom" and a.enter("wipe").side == "left"
    assert a.exit("fly", side="top").side == "top" and a.emphasize().effect == "pulse"
    with pytest.raises(ValueError, match=r"Text\('a'\).enter\(\): unknown effect 'spin'; valid effects: fade, fly"):
        a.enter("spin")
    with pytest.raises(ValueError, match=r"emphasize\(\): unknown effect 'fade'; valid effects: pulse, flash"):
        a.emphasize("fade")
    with pytest.raises(ValueError, match="effect 'fade' takes no side"):
        a.enter("fade", side="left")
    with pytest.raises(ValueError, match="fly side must be one of left, right, top, bottom; got 'up'"):
        a.enter("fly", side="up")


def test_effects_are_refused_where_they_cannot_work():
    a, b = sk.Text("a", name="a"), sk.Text("b", name="b")
    with pytest.raises(TypeError, match="a Connector takes no effects"):
        sk.Connector(a, b).enter()
    holder = sk.Column(sk.Text("pinned", at=(10, 10, 100, 50)), name="holder")
    with pytest.raises(ValueError, match=r"Column\('holder'\): a fly would move Text, which is placed in canvas"):
        holder.enter("fly")
    with pytest.raises(ValueError, match="a pulse would move Arrow"):
        sk.Row(sk.Arrow([(0, 0), (1, 1)]), name="r").emphasize("pulse")
    assert holder.enter("fade").effect == "fade" and holder.exit("wipe").effect == "wipe"
    s = sk.Deck().slide()
    with pytest.raises(ValueError, match="a step gives Text\\('a'\\) two effects"):
        s.step(a.enter(), a.emphasize())


def test_presence_rules():
    s = sk.Deck().slide("P")
    a, b, c = _texts(s, "a", "b", "c")
    s.step(a.enter())  # a hidden before step 1
    with pytest.raises(ValueError, match=r"step 2 enters Text\('a'\), which is already shown \(entered in step 1\)"):
        s.step(a.enter())
    s.step(b.exit())  # b shown from the start
    with pytest.raises(ValueError, match=r"step 3 exits Text\('b'\), which is hidden then \(exited in step 2\)"):
        s.step(b.exit())
    with pytest.raises(ValueError, match=r"step 3 emphasizes Text\('b'\), which is hidden then"):
        s.step(b.emphasize())
    s.step(c.emphasize())  # c is shown: its first enter or exit has not come
    with pytest.raises(
        ValueError, match=r"step 3 emphasizes Text\('c'\), which is hidden then \(before its first enter"
    ):
        s.step(c.enter())
    s.step(b.enter(), a.exit())
    data = s.deck.document().data["slides"][0]
    assert hidden_elements(data, 0) == ["a"] and hidden_elements(data, 2) == ["b"] and hidden_elements(data, 4) == ["a"]


def test_effects_need_their_element_on_the_slide():
    deck = sk.Deck()
    other = sk.Text("elsewhere", name="other")
    deck.slide().add(other)
    deck.slide().step(other.enter())
    with pytest.raises(
        ValueError, match=r"step 1 of slide 'untitled' gives an effect to Text\('other'\), which is not"
    ):
        deck.document()


def test_validator_checks_effects_and_timing_on_the_wire():
    data = json.loads((FIXTURES / "effects.json").read_text())
    assert validate_document(data) == []
    steps = data["slides"][1]["steps"]

    def problems(change):
        bad = copy.deepcopy(data)
        change(bad["slides"][1]["steps"])
        return validate_document(bad)

    assert any("no element 'ghost'" in p for p in problems(lambda st: st[0]["effects"][0].update(element="ghost")))
    assert any("needs a side" in p for p in problems(lambda st: st[0]["effects"][0].update(side=None)))
    assert any(
        "valid effects: pulse, flash" in p for p in problems(lambda st: st[3]["effects"][0].update(effect="fade"))
    )
    assert any(
        "which is already shown" in p
        for p in problems(
            lambda st: st[0]["effects"][1].update(kind="exit") or st[1]["effects"][0].update(kind="enter")
        )
    )
    assert any("sets nothing and has no effect" in p for p in problems(lambda st: st[3].pop("effects")))
    twice = problems(lambda st: st[0]["effects"].append(dict(st[0]["effects"][0])))
    assert any("a second effect of 'old' in one step" in p for p in twice)
    assert any(
        "play the effects of 'group' at overlapping" in p for p in problems(lambda st: st[4].update(trigger="with"))
    )
    assert steps[3]["trigger"] == "after"


def test_overlaps_are_found_on_the_wire():
    data = json.loads((FIXTURES / "timing.json").read_text())
    assert validate_document(data) == []
    data["slides"][0]["steps"][4]["trigger"] = "with"  # e.opacity with the time step: no shared key
    assert validate_document(data) == []
    data["slides"][0]["steps"][6]["trigger"] = "with"  # b, c with a (stop 2): no shared key either
    data["slides"][0]["steps"][6]["set"]["a.opacity"] = 0.1
    assert any("play 'a.opacity' at overlapping times" in p for p in validate_document(data))


# -- the reference cases for the runtime ---------------------------------------------------------


def test_timeline_cases_match_the_fixtures():
    cases = json.loads((FIXTURES / "frames" / "timeline_cases.json").read_text())["cases"]
    fixtures = {c["fixture"] for c in cases}
    assert {"timing", "effects", "advance_loop", "steps"} <= fixtures
    for case in cases:
        data = json.loads((FIXTURES / f"{case['fixture']}.json").read_text())
        slide = data["slides"][case["slide"]]
        assert case["stops"] == slide_stops(slide)
        if all(s.get("trigger", "click") == "click" for s in slide["steps"]):
            assert case["steps_applied"] == list(range(len(slide["steps"]) + 1))  # 0.1: stops are steps
    timing = next(c for c in cases if c["fixture"] == "timing" and c["slide"] == 0)
    assert timing["schedules"][1] == [[0.0, 1.0], [0.0, 1.0], [1.5, 2.0]] and timing["durations"] == [0.75, 2.0, 2.0]


# -- rehearsal -----------------------------------------------------------------------------------


def _timing_deck():
    import make_fixtures

    return make_fixtures.timing()


def test_apply_timings_sets_planned_times():
    deck = _timing_deck()
    path = FIXTURES / "frames" / "timings.json"
    assert deck.apply_timings(path) is deck
    assert [s.time for s in deck.slides] == [23.4, 9.5, None]  # slide-3 was not visited: unchanged
    assert [s.trigger for s in deck.slides[0].steps].count("click") == 2  # stops unchanged


def _every_slide(timings):
    """The timings with slide 3 visited too (advance=True needs the rehearsed time of every slide)."""
    out = copy.deepcopy(timings)
    out["slides"][2] = {"name": "slide-3", "seconds": 2.5, "stops": [2.5]}
    return out


def test_apply_timings_as_advance_makes_the_deck_run_by_itself():
    deck = _timing_deck()
    timings = json.loads((FIXTURES / "frames" / "timings.json").read_text())
    deck.apply_timings(_every_slide(timings), advance=True)
    first = deck.slides[0]
    assert [s.trigger for s in first.steps] == ["after", "with", "after", "with", "after", "after", "after"]
    # stop 0: 5.0 s rehearsed; its last step (b) ends at 0.75 s. The first slide is opened at the start
    # of the deck and plays no transition, so none is subtracted (0.2.0 subtracted its 0.4 s fade)
    assert first.steps[2].delay == round(5.0 - 0.75, 3)
    # stop 1: 12.4 s; its last step (e) ends at 2.0 s; the click step of stop 2 had a delay of 1.0 s
    assert first.steps[5].delay == round(1.0 + 12.4 - 2.0, 3)
    # stop 2 (the last): 6.0 s; it plays 2.0 s
    assert first.advance == 4.0 and first.time == 23.4
    assert last_stop(first) == 0
    clicks = deck.slides[1]
    # a slide entered from the one before: its 0.4 s fade comes before stop 0
    assert clicks.steps[0].delay == 3.0 - 0.4 and clicks.advance == 2.0
    # slide 3: stop 0 plays 1.7 s after its 0.4 s fade: 2.5 - 0.4 - 1.7 s are left
    assert deck.slides[2].advance == round(2.5 - 0.4 - 1.7, 3)
    assert validate_document(deck.document().to_dict()) == []


def test_apply_timings_with_advance_needs_every_slide():
    deck = _timing_deck()
    timings = json.loads((FIXTURES / "frames" / "timings.json").read_text())
    with pytest.raises(
        ValueError, match=r"advance=True needs the rehearsed time of every slide; missing: slide-3 \(not visited\)"
    ):
        deck.apply_timings(timings, advance=True)
    partial = {"slides": timings["slides"][:1]}
    with pytest.raises(ValueError, match="missing: slide-2, slide-3"):
        deck.apply_timings(partial, advance=True)
    assert [s.trigger for s in deck.slides[0].steps].count("click") == 2  # nothing changed
    deck.apply_timings(partial)  # without advance, a partial file only plans times
    assert [s.time for s in deck.slides] == [23.4, 15.0, None]  # slide 2 keeps the time it had


def test_apply_timings_stops_win_over_seconds():
    deck = _timing_deck()
    timings = json.loads((FIXTURES / "frames" / "timings.json").read_text())
    timings["slides"][0]["seconds"] = 9.0  # the stops add up to 23.4
    timings["slides"][1]["seconds"] = 9.6  # 9.5: within the rounding of three stops (0.05 s each)
    deck.apply_timings(timings)
    assert [s.time for s in deck.slides[:2]] == [23.4, 9.6]


def test_apply_timings_keeps_a_merged_stop_valid():
    """A switch at the end of a stop and the click step after it on the same key would start at once."""
    deck = sk.Deck("C")
    s = deck.slide("one")
    a = sk.Text("A", name="a")
    s.add(a)
    s.step(a.set(opacity=0.5), duration=1.0)  # stop 1: 0..1
    s.step(a.set(visible=False), duration=0.0, trigger="after")  # stop 1: a switch at its end, 1..1
    s.step(a.set(visible=True), duration=0.0)  # stop 2: on the same key
    timings = {
        "stagekit": "timings",
        "version": 1,
        "slides": [{"name": "slide-1", "seconds": 3, "stops": [1, 0.5, 1.5]}],
    }
    deck.apply_timings(timings, advance=True)
    # the click step would start at 1.0 s with the switch: the smallest delay the conflict rule accepts
    assert [(st.trigger, st.delay) for st in s.steps] == [("after", 1.0), ("after", 0.0), ("after", 0.001)]
    assert validate_document(deck.document().to_dict()) == []


def test_apply_timings_refuses_timings_of_another_deck():
    deck = _timing_deck()
    with pytest.raises(ValueError, match="no slide named 'intro' in the deck; slides: slide-1, slide-2, slide-3"):
        deck.apply_timings({"slides": [{"name": "intro", "seconds": 3, "stops": [3]}]})
    with pytest.raises(ValueError, match="slide 'slide-1' has 3 stops in the deck but 2 in the timings"):
        deck.apply_timings({"slides": [{"name": "slide-1", "seconds": 3, "stops": [1, 2]}]})
    with pytest.raises(ValueError, match="not rehearsal timings version 1"):
        deck.apply_timings({"stagekit": "timings", "version": 2, "slides": []})
    with pytest.raises(TypeError, match="a dict with a 'slides' list"):
        deck.apply_timings([1, 2])
    with pytest.raises(ValueError, match="must be finite and >= 0"):  # json.loads reads Infinity
        deck.apply_timings({"slides": [{"name": "slide-1", "seconds": float("inf"), "stops": [1e400, 2, 1]}]})


def test_api_describes_timing():
    step = {p["name"]: p for p in api_entry("Slide.step")["parameters"]}
    assert step["trigger"]["choices"] == ["click", "with", "after"] and step["trigger"]["default"] == "click"
    assert step["delay"]["default"] == 0.0 and step["delay"]["description"]
    enter = {p["name"]: p for p in api_entry("Text.enter")["parameters"]}
    assert enter["effect"]["choices"] == ["fade", "fly", "zoom", "wipe"]
    assert api_entry("Element.emphasize")["example"]
    assert api_entry("Deck.apply_timings")["example"]
    assert api_entry("Effect")["kind"] == "class"
    deck = {p["name"]: p for p in api_entry("Deck")["parameters"]}
    assert deck["loop"]["default"] is False
    slide = {p["name"]: p for p in api_entry("Slide")["parameters"]}
    assert slide["advance"]["description"] and slide["time"]["description"]
