/// <reference types="vite/client" />

declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<object, object, unknown>;
  export default component;
}

interface Window {
  /** Set to true by the runtime in ?shot=1 mode when the slide is drawn (docs/contract.md section 10). */
  __stagekit_ready?: boolean;
}
