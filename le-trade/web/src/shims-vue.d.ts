/// <reference types="vite/client" />

// Vite resolves these at build time; tsc needs to be told about the extension.
declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<{}, {}, any>
  export default component
}
