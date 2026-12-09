import pytest

from stagekit import Theme
from stagekit.theme import DARK
from stagekit.theme import LIGHT
from stagekit.theme import TOKEN_KINDS
from stagekit.theme import as_theme


def test_tokens_complete():
    assert set(LIGHT) == set(DARK) == set(TOKEN_KINDS)


def test_overrides_and_colours():
    theme = Theme("dark", accent=(1.0, 0.5, 0.0), font_size=28)
    assert theme.tokens["accent"] == "#ff8000" and theme.tokens["font-size"] == 28
    assert Theme.__from_data__(theme.__data__).__data__ == theme.__data__
    assert as_theme({"base": "dark", "fg": "#abc"}).tokens["fg"] == "#aabbcc"
    with pytest.raises(ValueError, match="valid tokens"):
        Theme(colour="#000000")
    with pytest.raises(ValueError, match="does not match"):
        Theme(fg="black")


def test_accent_is_a_plain_blue_and_the_cursor_follows_fg():
    from stagekit.theme import Theme

    light, dark = Theme("light"), Theme("dark")
    assert light.tokens["accent"] == "#1f62c4" and dark.tokens["accent"] == "#6ea8ff"
    assert light.tokens["cursor"] == light.tokens["fg"] and dark.tokens["cursor"] == dark.tokens["fg"]
    assert Theme("light", fg="#222244").tokens["cursor"] == "#222244"  # follows an overridden fg
    assert Theme("light", cursor="#ff0000", fg="#222244").tokens["cursor"] == "#ff0000"  # unless set
    series = {light.tokens[f"series-{k}"] for k in range(1, 7)}
    assert light.tokens["cursor"] not in series and dark.tokens["cursor"] not in {
        dark.tokens[f"series-{k}"] for k in range(1, 7)
    }
    assert Theme.__from_data__(Theme("dark", cursor="#00ff00").to_wire()).tokens["cursor"] == "#00ff00"
