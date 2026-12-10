"""A fake of the runtime's capture clock (docs/contract.md section 10), for testing the video export.

``fake_page(path, document)`` writes a static page that embeds ``document`` (so the export knows its
slides and positions) and, instead of the runtime, a small script implementing
``window.__stagekit_capture`` as the contract specifies: stops and their timelines (``trigger``,
``delay``, ``duration``), a transition of ``TRANSITION`` seconds into a slide whose transition is
not ``none``, stop 0 played on forward entry (also by ``goto(slide, 0, {enter: true})``, without a
transition), ``advance`` waits (none on the last slide without ``loop``), ``loop`` and ``wraps()``.
It draws a red box whose left edge is ``x(position) = 10 + 20 * index`` (the position's index in
the deck) and moves linearly
from the old to the new position over each play; a blue box starts moving at 50 px per capture
second when ``window.__stagekit_capture.playTime()`` starts the page's Time param ``t`` (it returns
``["t"]`` the first time and ``[]`` while ``t`` plays). The page has no play button: the export must
not depend on the Controls' markup.
"""

import json

from stagekit.export.html import embed_json

TRANSITION = 0.5

SCRIPT = r"""
(() => {
  const doc = JSON.parse(document.getElementById('stagekit-document').textContent);
  const slides = doc.slides;
  const stopsOf = (s) => {
    const stops = [[]];
    for (const st of s.steps) {
      if ((st.trigger || 'click') === 'click') stops.push([st]);
      else stops[stops.length - 1].push(st);
    }
    return stops;
  };
  const duration = (steps) => {
    const out = [];
    let T = 0;
    steps.forEach((st, j) => {
      const d = st.delay || 0;
      const start = j === 0 ? d : st.trigger === 'with' ? out[j - 1][0] + d : out[j - 1][1] + d;
      out.push([start, start + st.duration]);
      T = Math.max(T, start + st.duration);
    });
    return T;
  };
  const N = (i) => stopsOf(slides[i]).length - 1;
  const index = (i, p) => { let k = 0; for (let j = 0; j < i; j++) k += N(j) + 1; return k + p; };
  const X = (i, p) => 10 + 20 * index(i, p);
  let i = 0, p = 0, now = 0, play = null, pending = null, pressed = null, wraps = 0;
  const m = location.hash.match(/^#\/(\d+)\/(\d+)/);
  if (m) { i = +m[1] - 1; p = +m[2]; }
  const box = document.getElementById('box');
  const box2 = document.getElementById('box2');
  const label = document.getElementById('label');
  const x = () => {
    if (!play) return X(i, p);
    const u = play.d > 0 ? Math.min(1, (now - play.t0) / play.d) : 1;
    return play.x0 + (play.x1 - play.x0) * u;
  };
  const draw = () => {
    box.style.left = x() + 'px';
    box2.style.left = (pressed === null ? 10 : 10 + 50 * (now - pressed)) + 'px';
    label.textContent = `${i + 1}.${p} t=${now.toFixed(3)}`;
  };
  const arrived = (t) => {
    const goesOn = i < slides.length - 1 || doc.loop;
    pending = slides[i].advance != null && p === N(i) && goesOn ? t + slides[i].advance : null;
  };
  const next = (t) => {
    const x0 = x();
    if (p < N(i)) {
      p += 1;
      play = { t0: t, d: duration(stopsOf(slides[i])[p]), x0, x1: X(i, p) };
    } else if (i < slides.length - 1 || doc.loop) {
      if (i === slides.length - 1) wraps += 1;
      i = (i + 1) % slides.length;
      p = 0;
      const d = (slides[i].transition === 'none' ? 0 : %TRANSITION%) + duration(stopsOf(slides[i])[0]);
      play = { t0: t, d, x0, x1: X(i, 0) };
    } else {
      return 0;
    }
    pending = null;
    return play.d;
  };
  const settle = (t) => {
    for (;;) {
      const end = play ? play.t0 + play.d : Infinity;
      const due = pending !== null ? pending : Infinity;
      if (Math.min(end, due) > t) break;
      if (end <= due) { play = null; arrived(end); }
      else { const at = due; pending = null; now = at; next(at); }
    }
    now = t;
  };
  window.__stagekit_capture = {
    ready: Promise.resolve().then(() => { arrived(now); draw(); }),
    goto(slide, stop, options) {
      const k = typeof slide === 'number' ? slide - 1 : slides.findIndex((s) => s.name === slide);
      if (!(k >= 0 && k < slides.length)) return Promise.reject(new Error(`slide must be 1..${slides.length}`));
      if (!(stop >= 0 && stop <= N(k))) return Promise.reject(new Error(`stop must be 0..${N(k)}`));
      i = k; p = stop; play = null; pending = null;
      const d = options && options.enter && stop === 0 ? duration(stopsOf(slides[i])[0]) : 0;
      if (d > 0) play = { t0: now, d, x0: X(i, 0), x1: X(i, 0) };
      else arrived(now);
      draw();
      return Promise.resolve();
    },
    play(what) {
      if (what !== 'next') throw new Error('the fake plays next only');
      const d = next(now);
      settle(now);
      draw();
      return d;
    },
    advance(dt) {
      settle(now + dt);
      draw();
      return Promise.resolve();
    },
    idle: () => play === null && pending === null,
    playTime() {
      if (pressed !== null) return [];
      pressed = now;
      draw();
      return ['t'];
    },
    position: () => ({ slide: i + 1, stop: p }),
    now: () => now,
    wraps: () => wraps,
  };
})();
"""


def document(size=(320, 180), loop=False):
    """The fake's document: three slides (see the module); positions 1.0 1.1 1.2 2.0 3.0 3.1."""

    def slide(name, steps, transition="none", advance=None):
        out = {
            "name": name,
            "title": name.title(),
            "notes": "",
            "transition": transition,
            "root": {"type": "column", "name": "root", "props": {}, "children": []},
            "steps": steps,
        }
        if advance is not None:
            out["advance"] = advance
        return out

    return {
        "stagekit": 1,
        "title": "fake",
        "size": list(size),
        "params": {},
        "buffers": {},
        "loop": loop,
        "slides": [
            slide(
                "one",
                [
                    {"set": {}, "duration": 0.5},
                    {"set": {}, "duration": 0.25},
                    {"set": {}, "duration": 0.375, "trigger": "with", "delay": 0.125},
                ],
            ),
            slide("two", [{"set": {}, "duration": 0.25, "trigger": "after"}], transition="fade", advance=0.5),
            slide("three", [{"set": {}, "duration": 1.0}]),
        ],
    }


def fake_page(path, doc=None):
    """Write the fake page to ``path`` and return it."""
    doc = document() if doc is None else doc
    width, height = doc["size"]
    script = SCRIPT.replace("%TRANSITION%", json.dumps(TRANSITION))
    page = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>fake capture</title>
<style>
html, body {{ margin: 0; width: {width}px; height: {height}px; background: #fff; overflow: hidden; }}
#box, #box2 {{ position: absolute; width: 20px; height: 20px; }}
#box {{ top: 40px; background: #ff0000; }}
#box2 {{ top: 100px; background: #0000ff; }}
#label {{ position: absolute; left: 4px; top: 150px; font: 14px sans-serif; color: #111; }}
</style></head><body>
<div id="box"></div><div id="box2"></div><div id="label"></div>
<script type="application/json" id="stagekit-document">{embed_json(doc)}</script>
<script>{script}</script>
</body></html>
"""
    path.write_text(page, encoding="utf-8")
    return path
