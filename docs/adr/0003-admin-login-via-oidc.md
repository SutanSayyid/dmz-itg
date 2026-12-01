# ADR-0003: Admin login via company SSO (OIDC), simulated locally with Keycloak
Date: <date>   Status: Accepted   Deciders: EA, builder

## Context
Org standard forbids building username/password login. The builder needs to test locally without access to the production identity provider.
## Options considered
1. Local username/password for MVP, SSO later: fast; violates the standard; risky code that may survive into prod.
2. OIDC from day one, with Keycloak in Docker as a stand-in IdP: a bit more setup; switching to Entra ID/Okta later is configuration only.
## Decision
Option 2. Authorization Code flow with PKCE, server-side sessions, roles from IdP groups `igw-admins` and `igw-viewers`. MFA is enforced at the IdP, not in our code.
## Consequences
Keycloak realm export is committed (test users only, fake passwords) so anyone can reproduce the setup.
