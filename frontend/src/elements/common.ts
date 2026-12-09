// Shared pieces of the element components.

import { ref, type PropType, type Ref } from "vue";
import type { Ease, ElementType, NodeTypeMap } from "@/contract/types";
import { sidePoint } from "@/core/geometry";
import type { AnchorPoint, AnchorSide, ElementContext, PropPatch, ResolvedProps } from "@/core/registry";
import type { SlideContext } from "@/core/slide";
import { cssEase, type TweenDirection } from "@/core/tween";

/** The props declaration of an element component of type T. */
export function elementProps<T extends ElementType>() {
  return {
    node: { type: Object as PropType<NodeTypeMap[T]>, required: true as const },
    props: { type: Object as PropType<ResolvedProps<T>>, required: true as const },
    ctx: { type: Object as PropType<ElementContext>, required: true as const },
  };
}

/** A CSS transition of opacity for a patch: the step's duration and easing (none on arrival). */
export interface Fade {
  duration: number;
  ease: Ease;
  direction: TweenDirection;
}

export const NO_FADE: Fade = { duration: 0, ease: "linear", direction: "set" };

export function fadeCss(fade: Fade, property = "opacity"): string {
  return fade.duration > 0 && fade.direction !== "set" ? `${property} ${fade.duration}s ${cssEase(fade.ease, fade.direction)}` : "none";
}

/**
 * Take patches of the given props: the element animates them itself with a CSS opacity fade over
 * the step's duration (the contract's "an Svg cross-fades ids"). Returns the fade of the latest patch.
 */
export function useFadePatches(ctx: ElementContext, props: readonly string[]): Ref<Fade> {
  const fade = ref<Fade>(NO_FADE);
  ctx.onPatch((patch: PropPatch) => {
    if (!props.includes(patch.prop)) return false;
    fade.value = { duration: patch.duration, ease: patch.ease, direction: patch.direction };
    return true;
  });
  return fade;
}

/** Font size in px, or the theme token when null. */
export function fontSize(size: unknown, token = "font-size"): string {
  return typeof size === "number" ? `${size}px` : `var(--sk-${token})`;
}

/** The anchor point on a side of a DOM part, or null when the part is not rendered (display: none). */
export function partPoint(slide: SlideContext, element: Element | null | undefined, side: AnchorSide): AnchorPoint | null {
  if (!element || element.getClientRects().length === 0) return null;
  return sidePoint(slide.box(element), side);
}

/** Message of an unknown thrown value. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
