# ADR-0006: TypeScript end to end
Date: <date>   Status: Proposed (confirm against org approved stack)   Deciders: EA, builder

## Context
A non-specialist builder will build UI and backend with Claude. One language reduces context switching and lets UI and API share validation types.
## Options considered
1. TypeScript (React + Fastify + Node worker): one language, strong typing, mature OIDC and security libraries.
2. Python (FastAPI) backend + React UI: strong backend ecosystem; two languages.
## Decision
Option 1, with TypeScript strict mode, Zod validation shared between admin-web and admin-api, and a typed query builder (no hand-written SQL strings).
## Consequences
If the org standard names a different language, supersede this ADR before Phase 1.
