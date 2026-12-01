/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" builds the design preview: sample data in the browser, no API (see src/lib/demo.ts). */
  readonly VITE_DEMO?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
