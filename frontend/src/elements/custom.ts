// custom: the author's ES module, loaded from a Blob URL, exporting render({model, el}) and
// optionally returning a cleanup function. `model` reads and writes the listed params (through the
// param store) and the keys of `data` (local to the element).

import { defineComponent, h, onBeforeUnmount, onMounted, ref } from "vue";
import type { ParamValue } from "@/core/store";
import { elementProps, messageOf } from "./common";

export interface CustomModel {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  on(key: string, callback: (value: unknown) => void): () => void;
}

/** The model a custom module receives. */
export function createModel(
  store: { get(name: string): ParamValue; set(name: string, value: ParamValue): ParamValue; subscribe(names: string, cb: (name: string, value: ParamValue) => void): () => void },
  params: readonly string[],
  data: Record<string, unknown>,
): { model: CustomModel; dispose(): void } {
  const local = { ...data };
  const listeners = new Map<string, Set<(value: unknown) => void>>();
  const subscriptions: (() => void)[] = [];
  const check = (key: string) => {
    if (!params.includes(key) && !(key in local)) {
      throw new Error(`unknown key ${JSON.stringify(key)}; valid keys: ${[...params, ...Object.keys(local)].join(", ") || "none"}`);
    }
  };
  const model: CustomModel = {
    get(key) {
      check(key);
      return params.includes(key) ? store.get(key) : local[key];
    },
    set(key, value) {
      check(key);
      if (params.includes(key)) {
        store.set(key, value as ParamValue);
        return;
      }
      local[key] = value;
      for (const listener of listeners.get(key) ?? []) listener(value);
    },
    on(key, callback) {
      check(key);
      if (params.includes(key)) {
        const off = store.subscribe(key, (_name, value) => callback(value));
        subscriptions.push(off);
        return off;
      }
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key)!.add(callback);
      return () => listeners.get(key)?.delete(callback);
    },
  };
  return {
    model,
    dispose() {
      subscriptions.forEach((off) => off());
      listeners.clear();
    },
  };
}

/** Import an ES module from source text (a Blob URL; the bundler must leave this import alone). */
function importSource(source: string): Promise<Record<string, unknown>> {
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  return import(/* @vite-ignore */ url).finally(() => URL.revokeObjectURL(url)) as Promise<Record<string, unknown>>;
}

export const CustomElement = defineComponent({
  name: "SkCustom",
  props: elementProps<"custom">(),
  setup(props) {
    const host = ref<HTMLElement | null>(null);
    const { model, dispose } = createModel(props.ctx.params, props.props.params, props.props.data);
    let cleanup: (() => void) | null = null;
    let alive = true;
    onMounted(() => {
      const loading = importSource(props.props.source)
        .then((module) => {
          if (!alive || !host.value) return;
          if (typeof module.render !== "function") throw new Error("the module does not export render({model, el})");
          const result = (module.render as (args: { model: CustomModel; el: HTMLElement }) => unknown)({ model, el: host.value });
          if (typeof result === "function") cleanup = result as () => void;
        })
        .catch((error) => props.ctx.report("error", `custom module: ${messageOf(error)}`));
      props.ctx.waitFor?.(loading);
    });
    onBeforeUnmount(() => {
      alive = false;
      try {
        cleanup?.();
      } catch (error) {
        props.ctx.report("error", `custom cleanup: ${messageOf(error)}`);
      }
      dispose();
    });
    return () => h("div", { class: "sk-custom", ref: host });
  },
});
