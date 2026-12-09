// The step state machine of a slide (docs/contract.md section 5).
//
// state(k) = state(0) + patches 1..k. Forward tweens the keys of step k to state(k); backward plays
// the same tween reversed to state(k-1); arriving sets state(k) at once. A new tween on a key starts
// from the key's current value, so an interrupted tween continues smoothly.

import type { Ease, ElementType, Node, SceneObject, StagekitDocument, Theme } from "@/contract/types";
import { SETTABLE } from "@/contract/spec";
import type { ParamAnimator } from "./animate";
import { splitKey, stateAt } from "./deck";
import type { PropPatch, ReportLevel } from "./registry";
import type { ParamValue } from "./store";
import { scheduler as pageScheduler, Tween, tweenValue, type Scheduler, type TweenDefaults, type TweenDirection } from "./tween";

/** What the engine needs of an element instance (ElementInstance implements it). */
export interface PatchTarget {
  readonly type: ElementType;
  readonly node: Node;
  readonly overrides: Record<string, unknown>;
  applyPatch(patch: PropPatch): boolean;
  setOverride(prop: string, value: unknown): void;
  clearOverrides(): void;
}

export interface StepHost {
  document(): StagekitDocument;
  animator: ParamAnimator;
  scheduler?: Scheduler;
  /** The mounted elements of a slide: name -> instance (undefined when the slide is not mounted). */
  instances(slide: number): ReadonlyMap<string, PatchTarget> | undefined;
  report(level: ReportLevel, message: string): void;
  /** Called whenever a step writes element props (connectors re-measure). */
  changed?(): void;
}

/** The current value of a prop: its override (step state or tween frame), else the node's value. */
export function currentProp(target: PatchTarget, prop: string): unknown {
  return prop in target.overrides ? target.overrides[prop] : (target.node.props as Record<string, unknown>)[prop];
}

type Tokens = Theme["tokens"];

function objectStyle(node: Node, name: string, field: "color" | "opacity", tokens: Tokens): unknown {
  if (node.type !== "viewer") return undefined;
  const objects = node.props.objects.filter((o): o is SceneObject => o !== null && typeof o === "object" && "kind" in o);
  for (const object of objects) {
    const own = (o: { color: string | null; opacity: number; kind: string }) =>
      field === "opacity" ? o.opacity : (o.color ?? (o.kind === "mesh" || o.kind === "bodies" ? tokens["viewer-face"] : tokens.fg));
    if (object.name === name) return own(object);
    if (object.kind === "bodies") {
      const body = object.bodies.find((b) => b.name === name);
      if (body) {
        if (field === "opacity") return object.opacity;
        return object.color ?? body.objects.find((p) => p.color)?.color ?? tokens["viewer-face"];
      }
    }
  }
  return undefined;
}

/** What null and missing values stand for when a prop of `node` tweens. */
export function tweenDefaults(node: Node, prop: string, tokens: Tokens): TweenDefaults {
  if (prop === "background") return { color: tokens["viewer-bg"] };
  if (prop === "colors") return { keyColor: () => tokens.fg };
  if (prop === "styles") return { style: (name, field) => objectStyle(node, name, field, tokens) };
  return { color: tokens.fg };
}

export class StepEngine {
  private readonly tweens = new Map<string, Tween>();
  private readonly host: StepHost;

  constructor(host: StepHost) {
    this.host = host;
  }

  private get scheduler(): Scheduler {
    return this.host.scheduler ?? pageScheduler;
  }

  private setParam(name: string, value: unknown): void {
    try {
      this.host.animator.store.set(name, value as ParamValue);
    } catch (error) {
      this.host.report("error", error instanceof Error ? error.message : String(error));
    }
  }

  /** Set the state after `step` steps of a slide at once (arrival). Running tweens are finished first. */
  arrive(slide: number, step: number): void {
    this.finishAll();
    const doc = this.host.document();
    const state = stateAt(doc, slide, step);
    for (const [key, value] of state) if (!splitKey(key)) this.setParam(key, value);
    const instances = this.host.instances(slide);
    if (!instances) return;
    const before = new Map<PatchTarget, Record<string, unknown>>();
    for (const target of instances.values()) {
      before.set(target, { ...target.overrides });
      target.clearOverrides();
    }
    for (const [key, to] of state) {
      const split = splitKey(key);
      const target = split && instances.get(split[0]);
      if (!split || !target) continue;
      const prop = split[1];
      const previous = before.get(target)!;
      const from = prop in previous ? previous[prop] : (target.node.props as Record<string, unknown>)[prop];
      const patch: PropPatch = { prop, from, to, duration: 0, ease: "linear", direction: "set" };
      if (!target.applyPatch(patch)) target.setOverride(prop, to);
    }
    this.host.changed?.();
  }

  /** Go from step k-1 to step k of a slide (tweens). */
  forward(slide: number, k: number): void {
    this.play(slide, k, "forward");
  }

  /** Go from step k back to step k-1 of a slide (the same tweens reversed). */
  backward(slide: number, k: number): void {
    this.play(slide, k, "backward");
  }

  private play(slide: number, k: number, direction: TweenDirection): void {
    const doc = this.host.document();
    const step = doc.slides[slide]?.steps[k - 1];
    if (!step) return;
    const state = stateAt(doc, slide, direction === "forward" ? k : k - 1);
    for (const key of Object.keys(step.set)) {
      const to = state.get(key);
      const split = splitKey(key);
      if (!split) {
        try {
          void this.host.animator.tweenTo(key, to as ParamValue, step.duration, step.ease, direction);
        } catch (error) {
          this.host.report("error", error instanceof Error ? error.message : String(error));
        }
      } else {
        this.tweenProp(slide, split[0], split[1], to, step.duration, step.ease, direction);
      }
    }
  }

  /** Tween one element prop from its current value (handled by the element when it wants to). */
  tweenProp(slide: number, element: string, prop: string, to: unknown, duration: number, ease: Ease, direction: TweenDirection): void {
    const target = this.host.instances(slide)?.get(element);
    if (!target) return;
    const id = `${slide}/${element}.${prop}`;
    this.tweens.get(id)?.cancel();
    this.tweens.delete(id);
    const from = currentProp(target, prop);
    if (target.applyPatch({ prop, from, to, duration, ease, direction })) {
      this.host.changed?.();
      return;
    }
    const kind = SETTABLE[target.type]?.[prop] ?? "switch";
    // a switch applies at the start of a forward step: nothing to animate
    if (duration <= 0 || (kind === "switch" && direction !== "backward")) {
      target.setOverride(prop, to);
      this.host.changed?.();
      return;
    }
    const defaults = tweenDefaults(target.node, prop, this.host.document().theme.tokens);
    target.setOverride(prop, tweenValue(kind, from, to, 0, direction, defaults));
    const tween: Tween = new Tween(
      {
        duration,
        ease,
        direction,
        apply: (u, done) => {
          target.setOverride(prop, done ? to : tweenValue(kind, from, to, u, direction, defaults));
          this.host.changed?.();
        },
        onDone: () => {
          if (this.tweens.get(id) === tween) this.tweens.delete(id);
        },
      },
      this.scheduler,
    );
    this.tweens.set(id, tween);
  }

  /** True while any element or param tween of a step runs. */
  get busy(): boolean {
    return this.tweens.size > 0;
  }

  /** Jump every running tween (element props and params) to its end. */
  finishAll(): void {
    for (const tween of [...this.tweens.values()]) tween.finish();
    this.tweens.clear();
    this.host.animator.finishAll();
  }

  cancelAll(): void {
    for (const tween of [...this.tweens.values()]) tween.cancel();
    this.tweens.clear();
    this.host.animator.cancelAll();
  }
}
