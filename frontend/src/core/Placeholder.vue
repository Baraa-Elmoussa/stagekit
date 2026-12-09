<script setup lang="ts">
// Shown for element types no package has registered yet.
import { computed } from "vue";
import type { Node } from "@/contract/types";

const props = defineProps<{ node: Node; props: Record<string, unknown> }>();

const summary = computed(() => {
  const p = props.props;
  for (const key of ["text", "latex", "code", "src"]) {
    const value = p[key];
    if (typeof value === "string") return value.length > 120 ? `${value.slice(0, 117)}...` : value;
  }
  if (Array.isArray(p.objects)) return `${p.objects.length} scene object(s)`;
  if (Array.isArray(p.series)) return `${p.series.length} series`;
  if (Array.isArray(p.params)) return (p.params as string[]).join(", ");
  return "";
});
</script>

<template>
  <div class="sk-placeholder">
    <div class="sk-placeholder-type">{{ node.type }} <span class="sk-placeholder-name">{{ node.name }}</span></div>
    <div v-if="summary" class="sk-placeholder-summary">{{ summary }}</div>
  </div>
</template>
