/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" builds the design preview: sample data in the browser, no API (see src/lib/demo.ts). */
  readonly VITE_DEMO?: string;
  /** Neon Auth base URL, when Neon Auth is the login provider (ADR-0010). */
  readonly VITE_NEON_AUTH_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
