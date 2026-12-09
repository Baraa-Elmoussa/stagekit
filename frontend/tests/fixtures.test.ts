// Every fixture written by tests/make_fixtures.py checked against the contract from the TypeScript side.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import Ajv2020 from "ajv/dist/2020.js";
import type { Node, StagekitDocument, Track } from "@/contract/types";
import { DOCUMENT_VERSION, DYNAMIC_PROPS, ELEMENT_TYPES, PROP_DEFAULTS, SETTABLE, STEP_KEY_PATTERN } from "@/contract/spec";
import { BufferCache, sizeOf } from "@/core/buffers";
import { dependencies, isDynamic, isNDArray, isTrack, resolve, type ResolveContext } from "@/core/resolve";
import { resolveProps } from "@/core/registry";
import { fixtureNames, loadFixture, makeStore, SCHEMA } from "./helpers";

const ajv = new Ajv2020({ allErrors: true, strictTypes: false });
const validate = ajv.compile(JSON.parse(readFileSync(SCHEMA, "utf8")));

function nodes(doc: StagekitDocument): { node: Node; slide: number }[] {
  const out: { node: Node; slide: number }[] = [];
  doc.slides.forEach((slide, index) => {
    const stack: Node[] = [slide.root];
    while (stack.length) {
      const node = stack.pop()!;
      out.push({ node, slide: index });
      stack.push(...node.children);
    }
  });
  return out;
}

function tracks(value: unknown, out: Track[] = []): Track[] {
  if (value === null || typeof value !== "object") return out;
  if (isTrack(value)) out.push(value);
  for (const item of Array.isArray(value) ? value : Object.values(value)) tracks(item, out);
  return out;
}

const names = fixtureNames();

describe("fixtures", () => {
  it("cover every element type", () => {
    const types = new Set(names.flatMap((name) => nodes(loadFixture(name)).map(({ node }) => node.type)));
    expect([...types].sort()).toEqual([...ELEMENT_TYPES].sort());
  });

  describe.each(names)("%s", (name) => {
    const doc = loadFixture(name);

    it("matches the JSON Schema (ajv, draft 2020-12)", () => {
      const ok = validate(doc);
      expect(validate.errors ?? []).toEqual([]);
      expect(ok).toBe(true);
    });

    it("has the right version and complete props", () => {
      expect(doc.stagekit).toBe(DOCUMENT_VERSION);
      for (const { node } of nodes(doc)) {
        expect(ELEMENT_TYPES).toContain(node.type);
        const expected = Object.keys(PROP_DEFAULTS[node.type]);
        for (const key of expected) expect(node.props).toHaveProperty(key);
        for (const [key, value] of Object.entries(node.props)) {
          if (isDynamic(value)) expect(DYNAMIC_PROPS[node.type]).toContain(key);
        }
      }
    });

    it("decodes every buffer with the declared size", async () => {
      const cache = new BufferCache(doc.buffers);
      await cache.load();
      for (const [id, entry] of Object.entries(doc.buffers)) {
        const array = cache.get(id);
        expect(array.dtype).toBe(entry.dtype);
        expect(array.data.length).toBe(sizeOf(entry.shape));
        expect(cache.get(id)).toBe(array);
      }
    });

    it("resolves every prop of every node", () => {
      const store = makeStore(doc.params);
      const ctx: ResolveContext = { params: store, buffers: new BufferCache(doc.buffers) };
      for (const { node } of nodes(doc)) {
        const props = resolveProps(node.props as Record<string, unknown>, {}, ctx);
        expect(Object.keys(props)).toEqual(Object.keys(node.props));
        for (const dep of dependencies(node.props)) expect(store.has(dep)).toBe(true);
      }
    });

    it("samples every track at both ends and in between", () => {
      const store = makeStore(doc.params);
      const ctx: ResolveContext = { params: store, buffers: new BufferCache(doc.buffers) };
      for (const track of tracks(doc.slides)) {
        const body = track.$track;
        const spec = store.spec(body.param);
        const values = spec.kind === "slider" ? [spec.min, (spec.min + spec.max) / 2, spec.max] : spec.kind === "time" ? [0, (spec.frames - 1) / 2, spec.frames - 1] : [spec.value];
        for (const value of values) {
          store.set(body.param, value);
          const sample = resolve(track, ctx);
          expect(sample).not.toBeUndefined();
          if (isDynamic(body.values) && isNDArray(sample)) {
            const full = ctx.buffers.get((body.values as { $ref: string }).$ref);
            expect(sample.shape).toEqual(full.shape.slice(1));
          }
        }
      }
    });

    it("has steps that set settable props or known params", () => {
      for (const slide of doc.slides) {
        const byName = new Map<string, Node>();
        const stack: Node[] = [slide.root];
        while (stack.length) {
          const node = stack.pop()!;
          byName.set(node.name, node);
          stack.push(...node.children);
        }
        for (const step of slide.steps) {
          for (const key of Object.keys(step.set)) {
            expect(key).toMatch(STEP_KEY_PATTERN);
            if (!key.includes(".")) {
              expect(doc.params).toHaveProperty(key);
              continue;
            }
            const [element, prop] = key.split(".");
            const node = byName.get(element);
            expect(node, key).toBeDefined();
            expect(SETTABLE[node!.type]).toHaveProperty(prop);
          }
        }
      }
    });
  });
});
