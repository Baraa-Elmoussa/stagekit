// Print mode (?print=1): one page per slide position (slide s at position p = 0..N, the state after
// the stops 0..p, presence included), each with its own param store holding the values a talk
// presented from the start has there (the params carried from the slides before, then the slide's
// state), no transitions, tweens or effects; @page is sized to the logical canvas so printing to PDF
// gives one canvas per page.

import { createPinia } from "pinia";
import { defineComponent, h, nextTick, onBeforeUnmount, onMounted, ref, type PropType } from "vue";
import type { StagekitDocument } from "@/contract/types";
import type { BufferCache } from "./buffers";
import { carriedParams, elementState, hiddenElements, lastStop, stateAt, splitKey, stopSteps } from "./deck";
import type { ReportLevel } from "./registry";
import { waitUntilShownDrawn } from "./shot";
import { createSlideContext, SlideView, type SlideContext } from "./slide";
import { useParamStore, type ParamValue } from "./store";
import { themeVars } from "./theme";

interface Page {
  slide: number;
  /** The position (stops completed). */
  step: number;
  context: SlideContext;
}

export const PrintView = defineComponent({
  name: "SkPrint",
  props: {
    doc: { type: Object as PropType<StagekitDocument>, required: true },
    buffers: { type: Object as PropType<BufferCache>, required: true },
    report: { type: Function as PropType<(level: ReportLevel, message: string, element?: string) => void>, required: true },
  },
  emits: ["drawn"],
  setup(props, { emit }) {
    const doc = props.doc;
    const [w, hgt] = doc.size;
    const pages: Page[] = [];
    doc.slides.forEach((slide, index) => {
      for (let position = 0; position <= lastStop(slide); position++) {
        const step = stopSteps(slide, position);
        const store = useParamStore(createPinia());
        store.init(doc.params);
        const values: [string, unknown][] = Object.entries(carriedParams(doc, index));
        for (const [key, value] of [...values, ...stateAt(doc, index, step)]) {
          if (splitKey(key)) continue;
          try {
            store.set(key, value as ParamValue);
          } catch (error) {
            props.report("error", error instanceof Error ? error.message : String(error));
          }
        }
        const context = createSlideContext({
          index,
          doc,
          store,
          buffers: props.buffers,
          shot: true,
          report: props.report,
          initial: (name) => elementState(doc, index, step, name),
          hidden: hiddenElements(slide, step),
        });
        pages.push({ slide: index, step: position, context });
      }
    });
    const scale = ref(1);
    const fit = () => (scale.value = Math.min(1, (window.innerWidth - 32) / w));
    const style = document.createElement("style");
    style.textContent = `@page { size: ${w}px ${hgt}px; margin: 0; }`;
    onMounted(async () => {
      document.documentElement.classList.add("sk-print-mode");
      document.head.appendChild(style);
      fit();
      window.addEventListener("resize", fit);
      await nextTick();
      for (const page of pages) page.context.enterAll();
      // ready once every page is drawn: fonts, images decoded, videos seeked, viewers and plots rendered
      await waitUntilShownDrawn(pages.map((p) => p.context));
      emit("drawn", pages.map((p) => p.context));
    });
    onBeforeUnmount(() => {
      window.removeEventListener("resize", fit);
      style.remove();
      for (const page of pages) page.context.leaveAll();
    });
    return () =>
      h(
        "div",
        { class: ["sk-print", "sk-stage", "sk-shot", `sk-theme-${doc.theme.base}`], style: { ...themeVars(doc.theme), "--sk-page-w": `${w}px`, "--sk-page-h": `${hgt}px` } },
        pages.map((page) =>
          h(
            "section",
            {
              key: `${page.slide}-${page.step}`,
              class: "sk-print-page",
              "data-sk-page": `${page.slide + 1}/${page.step}`,
              style: { width: `${w * scale.value}px`, height: `${hgt * scale.value}px` },
            },
            [
              h("div", { class: "sk-canvas", style: { width: `${w}px`, height: `${hgt}px`, transform: `scale(${scale.value})` } }, [
                h(SlideView, { context: page.context, visible: true }),
              ]),
            ],
          ),
        ),
      );
  },
});
