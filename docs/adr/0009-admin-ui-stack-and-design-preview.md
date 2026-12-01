# ADR-0009: Admin UI stack (Tailwind + shadcn/Radix) and a static design preview on Vercel
Date: 2026-12-01   Status: Accepted (builder; for EA review)   Deciders: builder

## Context
The admin UI must follow docs/standards/GLOBAL-DESIGN.md (colour tokens, type scale, light and dark sets) and the builder asked for shadcn components with a glass treatment. The builder also wants to see the UI online on Vercel, but there is no cloud identity provider yet (ADR-0007), and the admin app must never run with login disabled.

## Decision
1. **UI stack:** Tailwind CSS 4 with the GLOBAL-DESIGN tokens as CSS variables (one name per token, values swapped for dark mode), shadcn-style components written into `apps/admin-web/src/components/ui` on Radix primitives (`radix-ui`), Lucide icons, Inter + IBM Plex Mono self-hosted via Fontsource (no third-party font requests, CSP stays `'self'`).
2. **Glass, within the design rules:** translucent surfaces with backdrop blur, a 1px hairline and a 1px light edge. No resting shadows (the Hairline Rule). Tints behind glass carry meaning only: the environment owner (dev = commit indigo, prod = sales rose).
3. **Design preview:** a separate build (`npm run build:preview`, `VITE_DEMO=1`) swaps the HTTP client for an in-browser sample-data client (`src/lib/demo.ts`). It has no backend, no secrets, no real data; its keys are random strings that work nowhere. The real build does not contain the preview code (checked by grepping the bundle). `vercel.json` deploys only this preview, with strict security headers and `noindex`.

## Update 2026-12-01: Vercel Services
vercel.json now deploys the real app as one project with two services, `web` (the UI, `/`) and `api` (admin-api, `/api/*`), no bindings (docs/VERCEL.md). The design preview is still available by setting `VITE_DEMO=1` for the `web` build. The `api` service refuses to start without an https OIDC issuer, so nothing runs with login switched off.

## Consequences
- The real admin app is still only run locally (or later behind a real IdP). The Vercel URL shows the design, not the gateway.
- CSP for the UI allows inline *styles* (`style-src 'self' 'unsafe-inline'`): Radix injects a `<style>` element for scroll locking. Scripts stay `'self'` only.
- New dependencies (all pinned, released at least two weeks before use): tailwindcss 4.3.5, @tailwindcss/vite 4.3.5, radix-ui 1.8.1, class-variance-authority 0.7.1, clsx 2.1.1, tailwind-merge 3.7.0, lucide-react 1.73.0, tw-animate-css 1.4.0, @fontsource-variable/inter 5.3.0, @fontsource/ibm-plex-mono 5.3.0.
