/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPinia, setActivePinia } from "pinia";
import type { Param, StagekitDocument } from "@/contract/types";
import { useParamStore, type ParamStore } from "@/core/store";

export const FIXTURES = fileURLToPath(new URL("../../tests/fixtures/", import.meta.url));
export const SCHEMA = fileURLToPath(new URL("../../src/stagekit/schema/document.schema.json", import.meta.url));

export function fixtureNames(): string[] {
  return readdirSync(FIXTURES)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.replace(/\.json$/, ""))
    .sort();
}

export function loadFixture(name: string): StagekitDocument {
  return JSON.parse(readFileSync(`${FIXTURES}${name}.json`, "utf8")) as StagekitDocument;
}

export function makeStore(params: Record<string, Param>): ParamStore {
  setActivePinia(createPinia());
  const store = useParamStore();
  store.init(params);
  return store;
}
