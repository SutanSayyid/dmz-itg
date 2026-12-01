# ADR-0002: Separate admin plane from data plane
Date: <date>   Status: Accepted   Deciders: EA, builder

## Context
The gateway has two very different audiences: a few admins managing keys, and machine callers reading data from the internet via the DMZ. If they share one app, any bug in admin code is exposed to the internet.
## Options considered
1. One app, one port, role checks only: simplest; admin attack surface exposed in the DMZ.
2. Two apps (admin-api internal, data-api in DMZ) sharing a code package: slightly more setup; DMZ exposure limited to read endpoints.
## Decision
Option 2. admin-web/admin-api run on the internal network only; data-api is the only DMZ component. They use separate database roles.
## Consequences
Two deployables. A compromise of data-api cannot change keys or scopes (only read them).
