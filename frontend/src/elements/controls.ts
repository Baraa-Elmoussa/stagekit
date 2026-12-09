// controls: one widget per param (slider, toggle, select, time with play/pause and a scrubber).
// Pointer positions are read relative to the widget's on-screen box, so dragging works at any CSS
// scale of the canvas.

import { defineComponent, h, onBeforeUnmount, ref, type PropType } from "vue";
import type { ElementContext } from "@/core/registry";
import type { Param } from "@/contract/types";
import { paramAnimator } from "@/core/animate";
import type { ParamStore, ParamValue } from "@/core/store";
import { elementProps, messageOf } from "./common";

function decimals(step: number): number {
  if (!(step > 0)) return 2;
  const text = String(step);
  const dot = text.indexOf(".");
  if (text.includes("e-")) return Number(text.split("e-")[1]);
  return dot < 0 ? 0 : Math.min(6, text.length - dot - 1);
}

function snap(value: number, min: number, max: number, step: number): number {
  const snapped = step > 0 ? min + Math.round((value - min) / step) * step : value;
  return Math.min(max, Math.max(min, Number(snapped.toFixed(10))));
}

/** A horizontal range widget (role slider) drawn with theme tokens. */
export const Range = defineComponent({
  name: "SkRange",
  props: {
    value: { type: Number, required: true },
    min: { type: Number, required: true },
    max: { type: Number, required: true },
    step: { type: Number, default: 0 },
    label: { type: String, default: "" },
    text: { type: String, default: "" },
  },
  emits: { input: (value: number) => typeof value === "number" },
  setup(props, { emit }) {
    const track = ref<HTMLElement | null>(null);
    let pointer: number | null = null;
    const span = () => props.max - props.min || 1;
    const set = (value: number) => {
      const next = snap(value, props.min, props.max, props.step);
      if (next !== props.value) emit("input", next);
    };
    const fromPointer = (event: PointerEvent) => {
      const rect = track.value?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const u = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      set(props.min + u * span());
    };
    const onDown = (event: PointerEvent) => {
      if (event.button > 0) return;
      pointer = event.pointerId;
      (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
      (event.currentTarget as HTMLElement).focus();
      fromPointer(event);
      event.preventDefault();
    };
    const onMove = (event: PointerEvent) => {
      if (pointer === event.pointerId) fromPointer(event);
    };
    const onUp = (event: PointerEvent) => {
      if (pointer === event.pointerId) pointer = null;
    };
    const onKey = (event: KeyboardEvent) => {
      const step = props.step > 0 ? props.step : span() / 100;
      const moves: Record<string, number> = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step, PageUp: 10 * step, PageDown: -10 * step };
      if (event.key in moves) set(props.value + moves[event.key]);
      else if (event.key === "Home") set(props.min);
      else if (event.key === "End") set(props.max);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    return () => {
      const u = Math.min(1, Math.max(0, (props.value - props.min) / span()));
      return h(
        "div",
        {
          class: "sk-range",
          role: "slider",
          tabindex: 0,
          "aria-label": props.label,
          "aria-valuemin": props.min,
          "aria-valuemax": props.max,
          "aria-valuenow": props.value,
          "aria-valuetext": props.text || undefined,
          onPointerdown: onDown,
          onPointermove: onMove,
          onPointerup: onUp,
          onPointercancel: onUp,
          onKeydown: onKey,
        },
        [
          h("div", { class: "sk-range-track", ref: track }, [
            h("div", { class: "sk-range-fill", style: { width: `${u * 100}%` } }),
            h("div", { class: "sk-range-thumb", style: { left: `${u * 100}%` } }),
          ]),
        ],
      );
    };
  },
});

const PLAY = "M5 3.5v13l11-6.5z";
const PAUSE = "M5 3.5h3.5v13H5zM11.5 3.5H15v13h-3.5z";

function icon(path: string) {
  return h("svg", { viewBox: "0 0 20 20", width: "1em", height: "1em", "aria-hidden": "true" }, [h("path", { d: path, fill: "currentColor" })]);
}

/** One widget: re-renders only when its own param changes. */
const Control = defineComponent({
  name: "SkControl",
  props: {
    name: { type: String, required: true },
    ctx: { type: Object as PropType<ElementContext>, required: true },
  },
  setup(props) {
    const store: ParamStore = props.ctx.params;
    const animator = paramAnimator(store);
    const name = props.name;
    const set = (value: ParamValue) => {
      try {
        store.set(name, value);
      } catch (error) {
        props.ctx.report("error", messageOf(error));
      }
    };
    onBeforeUnmount(() => {
      if (store.has(name) && store.spec(name).kind === "time") animator.pause(name);
    });
    return () => {
      const spec: Param = store.spec(name);
      const value = store.get(name);
      const label = spec.label || name;
      let parts;
      switch (spec.kind) {
        case "slider": {
          const text = (value as number).toFixed(decimals(spec.step));
          parts = [
            h("span", { class: "sk-control-label" }, label),
            h(Range, { value: value as number, min: spec.min, max: spec.max, step: spec.step, label, text, onInput: (v: number) => set(v) }),
            h("span", { class: "sk-control-value" }, text),
          ];
          break;
        }
        case "toggle":
          parts = [
            h("span", { class: "sk-control-label" }, label),
            h(
              "button",
              { class: ["sk-toggle", { "sk-on": value === true }], role: "switch", "aria-checked": value === true, "aria-label": label, onClick: () => set(!value) },
              [h("span", { class: "sk-toggle-knob" })],
            ),
            h("span", { class: "sk-control-value" }, value ? "on" : "off"),
          ];
          break;
        case "select":
          parts = [
            h("span", { class: "sk-control-label" }, label),
            h(
              "select",
              {
                class: "sk-select",
                "aria-label": label,
                value: String(spec.options.indexOf(value as string | number)),
                onChange: (event: Event) => set(spec.options[Number((event.target as HTMLSelectElement).value)]),
              },
              spec.options.map((option, i) => h("option", { value: String(i), key: i }, String(option))),
            ),
            h("span", { class: "sk-control-value" }),
          ];
          break;
        case "time": {
          const playing = animator.playing[name] === true;
          const frame = Math.round(value as number);
          const text = `${frame} / ${spec.frames - 1}`;
          parts = [
            h("span", { class: "sk-control-label" }, label),
            h("div", { class: "sk-time" }, [
              h("button", { class: "sk-play", "aria-label": playing ? `Pause ${label}` : `Play ${label}`, onClick: () => animator.toggle(name) }, [
                icon(playing ? PAUSE : PLAY),
              ]),
              h(Range, { value: value as number, min: 0, max: spec.frames - 1, step: 1, label, text, onInput: (v: number) => set(v) }),
            ]),
            h("span", { class: "sk-control-value" }, text),
          ];
          break;
        }
      }
      return h("div", { class: ["sk-control", `sk-control-${spec.kind}`] }, parts);
    };
  },
});

export const ControlsElement = defineComponent({
  name: "SkControls",
  props: elementProps<"controls">(),
  setup(props) {
    const store: ParamStore = props.ctx.params;
    return () => {
      const p = props.props;
      return h(
        "div",
        { class: ["sk-controls", `sk-controls-${p.direction}`] },
        p.params.map((name) => {
          if (!store.has(name)) {
            props.ctx.report("error", `controls: unknown param "${name}"`);
            return null;
          }
          return h(Control, { key: name, name, ctx: props.ctx });
        }),
      );
    };
  },
});
