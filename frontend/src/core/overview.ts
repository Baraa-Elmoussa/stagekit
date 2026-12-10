// The overview grid (Escape or o): one card per slide, click or Enter to jump.

import { defineComponent, h, type PropType } from "vue";
import type { StagekitDocument } from "@/contract/types";
import { lastStop } from "./deck";

export const Overview = defineComponent({
  name: "SkOverview",
  props: {
    doc: { type: Object as PropType<StagekitDocument>, required: true },
    current: { type: Number, required: true },
    selected: { type: Number, required: true },
  },
  emits: ["jump", "close"],
  setup(props, { emit }) {
    return () =>
      h(
        "div",
        {
          class: "sk-overview",
          role: "dialog",
          "aria-label": "Slides",
          onClick: (event: MouseEvent) => {
            if (event.target === event.currentTarget) emit("close");
          },
        },
        [
          h(
            "ol",
            { class: "sk-overview-grid" },
            props.doc.slides.map((slide, index) =>
              h(
                "li",
                {
                  key: slide.name,
                  class: ["sk-overview-card", { "sk-current": index === props.current, "sk-selected": index === props.selected }],
                  onClick: () => emit("jump", index),
                },
                [
                  h("span", { class: "sk-overview-number" }, String(index + 1)),
                  h("span", { class: "sk-overview-title" }, slide.title || slide.name),
                  // positions count stops (contract section 5): the clicks the slide takes
                  lastStop(slide) ? h("span", { class: "sk-overview-steps" }, `${lastStop(slide)} step${lastStop(slide) > 1 ? "s" : ""}`) : null,
                ],
              ),
            ),
          ),
        ],
      );
  },
});
