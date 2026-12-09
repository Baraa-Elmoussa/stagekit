// A slide's view of the one parameter store that can be frozen (docs/contract.md section 5).
//
// The store is global, so arriving on a slide (which sets its params at once) would also move
// what the outgoing slide shows while a transition still draws it. The engine freezes the
// outgoing slide's view before it sets the new state and thaws it when the transition ends: while
// frozen, reads return the values of the moment of freezing and listeners hear nothing; thawing
// re-reads everything and tells listeners what changed meanwhile. Writes always go to the store.

import { ref } from "vue";
import type { ParamListener, ParamStore, ParamValue } from "./store";

export interface FreezableStore extends ParamStore {
  /** The store this view reads and writes. */
  readonly base: ParamStore;
  readonly frozen: boolean;
  /** Keep showing the current values (until `thaw`). */
  freeze(): void;
  /** Follow the store again; listeners hear about every param that changed while frozen. */
  thaw(): void;
}

interface Subscription {
  keys: string[];
  listener: ParamListener;
}

/** The store under a view (a view of a view included), or the store itself. */
export function baseStore(store: ParamStore): ParamStore {
  let s = store;
  while ((s as Partial<FreezableStore>).base) s = (s as FreezableStore).base;
  return s;
}

export function freezableStore(base: ParamStore): FreezableStore {
  // Bumped on thaw: every reactive read depends on it, so thawing re-renders what was frozen.
  const epoch = ref(0);
  let values: Record<string, ParamValue> | null = null;
  let live: Map<string, unknown> | null = null;
  const subscriptions = new Set<Subscription>();

  const view: FreezableStore = {
    base,
    get frozen() {
      return values !== null;
    },
    init: (params) => base.init(params),
    has: (name) => base.has(name),
    names: () => base.names(),
    spec: (name) => base.spec(name),
    get(name) {
      void epoch.value;
      if (values && name in values) {
        base.spec(name);
        return values[name];
      }
      return base.get(name);
    },
    set: (name, value) => base.set(name, value),
    setMany: (next) => base.setMany(next),
    subscribe(names, listener) {
      const subscription: Subscription = { keys: Array.isArray(names) ? [...names] : [names], listener };
      const off = base.subscribe(names, (name, value, previous) => {
        if (values === null) listener(name, value, previous);
      });
      subscriptions.add(subscription);
      return () => {
        subscriptions.delete(subscription);
        off();
      };
    },
    coordinate(name, value) {
      return base.coordinate(name, value === undefined ? view.get(name) : value);
    },
    values: () => (values ? { ...base.values(), ...values } : base.values()),
    reset: () => base.reset(),
    getLive(id) {
      void epoch.value;
      return live ? live.get(id) : base.getLive(id);
    },
    setLive: (id, value) => base.setLive(id, value),
    liveValues: () => (live ? Object.fromEntries(live) : base.liveValues()),
    freeze() {
      if (values !== null) return;
      values = base.values();
      // every live value of the moment of freezing (one landing during the transition is not shown)
      live = new Map(Object.entries(base.liveValues()));
    },
    thaw() {
      if (values === null) return;
      const held = values;
      values = null;
      live = null;
      epoch.value++;
      for (const [name, previous] of Object.entries(held)) {
        if (!base.has(name)) continue;
        const value = base.get(name);
        if (value === previous) continue;
        for (const s of [...subscriptions]) if (s.keys.includes(name) || s.keys.includes("*")) s.listener(name, value, previous);
      }
    },
  };
  return view;
}
