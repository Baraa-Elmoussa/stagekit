// The one parameter store (docs/contract.md sections 4 and 13). WP3 builds tweening on `set`.

import { defineStore } from "pinia";
import { reactive } from "vue";
import type { Param } from "@/contract/types";
import type { ParamValue } from "@/contract/protocol";

export type { ParamValue };
export type ParamListener = (name: string, value: ParamValue, previous: ParamValue) => void;

/** The public interface of the parameter store. */
export interface ParamStore {
  /** Replace every param (document load or reload) and forget live values. */
  init(params: Record<string, Param>): void;
  has(name: string): boolean;
  names(): string[];
  /** The param's document entry; throws for an unknown name. */
  spec(name: string): Param;
  /** Current value (reactive in Vue); throws for an unknown name. */
  get(name: string): ParamValue;
  /** Set a value: normalised (clamped / validated), listeners called synchronously. Returns the stored value. */
  set(name: string, value: ParamValue): ParamValue;
  setMany(values: Record<string, ParamValue>): void;
  /** Listen to one param, several, or "*" (every param). Returns the unsubscribe function. */
  subscribe(names: string | string[], listener: ParamListener): () => void;
  /** Track-axis coordinate of a value (default: the current value). */
  coordinate(name: string, value?: ParamValue): number;
  /** Snapshot of every value. */
  values(): Record<string, ParamValue>;
  /** Every param back to its document value. */
  reset(): void;
  /** Latest value pushed for a $live id (reactive); undefined before the first update. */
  getLive(id: string): unknown;
  setLive(id: string, value: unknown): void;
  /** Snapshot of every live value received (id -> value). */
  liveValues(): Record<string, unknown>;
}

/** Normalise a value for a param: clamp numbers, validate kinds. Throws with the valid choices. */
export function normalizeValue(spec: Param, name: string, value: ParamValue): ParamValue {
  switch (spec.kind) {
    case "slider":
    case "time": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(`param ${name}: expected a finite number; got ${JSON.stringify(value)}`);
      }
      const lo = spec.kind === "slider" ? spec.min : 0;
      const hi = spec.kind === "slider" ? spec.max : spec.frames - 1;
      return Math.min(hi, Math.max(lo, value));
    }
    case "toggle":
      if (typeof value !== "boolean") throw new Error(`param ${name}: expected true or false; got ${JSON.stringify(value)}`);
      return value;
    case "select":
      if (!spec.options.includes(value as string | number)) {
        throw new Error(`param ${name}: expected one of ${JSON.stringify(spec.options)}; got ${JSON.stringify(value)}`);
      }
      return value;
  }
}

/** Track-axis coordinate: numbers as is, toggle 0/1, select option index. */
export function coordinateOf(spec: Param, value: ParamValue): number {
  if (spec.kind === "toggle") return value ? 1 : 0;
  if (spec.kind === "select") return spec.options.indexOf(value as string | number);
  return value as number;
}

export const useParamStore = defineStore("stagekit-params", (): ParamStore => {
  let specs: Record<string, Param> = {};
  const state = reactive<{ values: Record<string, ParamValue>; live: Record<string, unknown> }>({ values: {}, live: {} });
  const listeners = new Map<string, Set<ParamListener>>();

  function spec(name: string): Param {
    const found = specs[name];
    if (!found) throw new Error(`unknown param ${JSON.stringify(name)}; params: ${Object.keys(specs).join(", ") || "none"}`);
    return found;
  }

  function notify(name: string, value: ParamValue, previous: ParamValue) {
    for (const key of [name, "*"]) {
      for (const listener of listeners.get(key) ?? []) listener(name, value, previous);
    }
  }

  const store: ParamStore = {
    init(params) {
      specs = { ...params };
      state.values = Object.fromEntries(Object.entries(params).map(([k, p]) => [k, p.value]));
      state.live = {};
    },
    has: (name) => name in specs,
    names: () => Object.keys(specs),
    spec,
    get(name) {
      spec(name);
      return state.values[name];
    },
    set(name, value) {
      const next = normalizeValue(spec(name), name, value);
      const previous = state.values[name];
      if (next !== previous) {
        state.values[name] = next;
        notify(name, next, previous);
      }
      return next;
    },
    setMany(values) {
      for (const [name, value] of Object.entries(values)) store.set(name, value);
    },
    subscribe(names, listener) {
      const keys = Array.isArray(names) ? names : [names];
      for (const key of keys) {
        if (key !== "*") spec(key);
        if (!listeners.has(key)) listeners.set(key, new Set());
        listeners.get(key)!.add(listener);
      }
      return () => keys.forEach((key) => listeners.get(key)?.delete(listener));
    },
    coordinate(name, value) {
      return coordinateOf(spec(name), value === undefined ? store.get(name) : value);
    },
    values: () => ({ ...state.values }),
    reset() {
      for (const [name, p] of Object.entries(specs)) store.set(name, p.value);
    },
    getLive: (id) => state.live[id],
    setLive(id, value) {
      state.live[id] = value;
    },
    liveValues: () => ({ ...state.live }),
  };
  return store;
});
