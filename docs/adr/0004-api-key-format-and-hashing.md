# ADR-0004: API key format and storage
Date: <date>   Status: Accepted   Deciders: EA, builder

## Context
Keys grant access to company data and will be stored by product teams. A leak of the gateway DB must not leak usable keys.
## Options considered
1. Random UUID stored in plain text: easy; a DB leak exposes every key.
2. Random key, stored as bcrypt/argon2: safe; slow on every request and needs a scan or separate ID to find the row.
3. Prefixed key with public keyId + 256-bit secret, stored as HMAC-SHA256 with a pepper held outside the DB: fast, safe for high-entropy secrets, leaks detectable by prefix.
## Decision
Option 3. Format `igw_<env>_<keyId>_<secret>`; show once; max 2 active keys per product; max 90-day expiry; constant-time comparison.
## Consequences
Losing the pepper invalidates all keys (must be backed up in the secret store). Pepper rotation requires reissuing keys (RUNBOOK procedure).
