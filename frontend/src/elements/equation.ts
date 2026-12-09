// equation: KaTeX with named terms as spans `sk-term-<name>`; `focus` dims everything but one
// term (cross-faded over the step), `colors` colour terms (tweened per frame without re-rendering).

import { defineComponent, h, onMounted, ref, watch, watchEffect } from "vue";
import katex from "katex";
import { useSlide } from "@/core/slide";
import { elementProps, fadeCss, fontSize, messageOf, NO_FADE, partPoint, useFadePatches, type Fade } from "./common";
import { equationTerms, termClass, termsToKatex } from "./terms";

export interface CompiledEquation {
  html: string;
  terms: string[];
  error: string | null;
}

const cache = new Map<string, CompiledEquation>();

/** KaTeX HTML of an equation with its terms (cached). */
export function compileEquation(latex: string, display: boolean): CompiledEquation {
  const key = `${display ? "D" : "I"}${latex}`;
  let compiled = cache.get(key);
  if (!compiled) {
    try {
      const terms = equationTerms(latex);
      const html = katex.renderToString(termsToKatex(latex), {
        displayMode: display,
        throwOnError: true,
        output: "htmlAndMathml",
        trust: (context) => context.command === "\\htmlClass",
        strict: (code: string) => (code === "htmlExtension" ? "ignore" : "warn"),
      });
      compiled = { html, terms, error: null };
    } catch (error) {
      compiled = { html: "", terms: [], error: messageOf(error) };
    }
    if (cache.size > 200) cache.clear();
    cache.set(key, compiled);
  }
  return compiled;
}

export const EquationElement = defineComponent({
  name: "SkEquation",
  props: elementProps<"equation">(),
  setup(props) {
    const ctx = props.ctx;
    const slide = useSlide();
    const host = ref<HTMLElement | null>(null);
    const fade = useFadePatches(ctx, ["focus"]);
    const version = ref(0);
    let spans = new Map<string, HTMLElement[]>();
    let dimmed: HTMLElement[] = [];

    function render(): void {
      const element = host.value;
      if (!element) return;
      const compiled = compileEquation(props.props.latex, props.props.display);
      if (compiled.error) {
        ctx.report("error", `LaTeX: ${compiled.error}`);
        element.textContent = props.props.latex;
        element.classList.add("sk-equation-error");
      } else {
        element.innerHTML = compiled.html;
        element.classList.remove("sk-equation-error");
      }
      spans = new Map(compiled.terms.map((name) => [name, [...element.querySelectorAll<HTMLElement>(`.katex-html .${termClass(name)}`)]]));
      dimmed = [];
      version.value++;
    }

    function focus(name: string | null, how: Fade): void {
      const transition = fadeCss(how);
      const next: HTMLElement[] = [];
      const targets = name !== null ? (spans.get(name) ?? []) : [];
      if (name !== null && !targets.length) ctx.report("warn", `focus: no term "${name}" in the equation`);
      const walk = (parent: Element) => {
        for (const child of parent.children) {
          if (!(child instanceof HTMLElement)) continue;
          if (targets.includes(child)) continue;
          if (targets.some((t) => child.contains(t))) walk(child);
          else next.push(child);
        }
      };
      const base = host.value?.querySelector(".katex-html");
      if (targets.length && base) walk(base);
      const keep = new Set(next);
      for (const element of dimmed) {
        if (keep.has(element)) continue;
        element.style.transition = transition;
        element.style.opacity = "";
      }
      for (const element of next) {
        element.style.transition = transition;
        element.style.opacity = "var(--sk-dim-opacity)";
      }
      dimmed = next;
    }

    ctx.provideAnchors((part, _point, side) => {
      return part === null ? null : partPoint(slide, spans.get(part)?.[0], side);
    });

    onMounted(() => {
      render();
      focus(props.props.focus, NO_FADE);
    });
    watch([() => props.props.latex, () => props.props.display], () => {
      render();
      focus(props.props.focus, NO_FADE);
    });
    watch(
      () => props.props.focus,
      (name) => {
        focus(name, fade.value);
        fade.value = NO_FADE;
      },
      { flush: "post" },
    );
    // colours change every frame while they tween: write them straight into the term spans
    watchEffect(
      () => {
        void version.value;
        const colors = props.props.colors ?? {};
        for (const [name, elements] of spans) {
          const color = colors[name] ?? "";
          for (const element of elements) element.style.color = color;
        }
      },
      { flush: "post" },
    );

    return () =>
      h("div", {
        class: ["sk-equation", { "sk-equation-inline": !props.props.display }],
        ref: host,
        style: { fontSize: fontSize(props.props.size) },
      });
  },
});
