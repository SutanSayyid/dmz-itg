# ADR-0005: On-prem pulls data from products; products never push in
Date: <date>   Status: Accepted   Deciders: EA, builder

## Context
Products run on cloud databases; landing is on-prem. Push requires inbound connections into the company network and write endpoints exposed in the DMZ.
## Options considered
1. Products push via a write API in the DMZ: products control timing; adds an internet-facing write path and payload validation burden.
2. On-prem puller connects outbound to each product DB with a read-only user: no inbound firewall rule for ingestion; gateway controls schedule and table list.
## Decision
Option 2 for the MVP and pilot. A write API is a future ADR only if a source cannot expose a read-only DB user.
## Consequences
Each product must provide a read-only DB user and allow the company's outbound IP. Firewall rules are outbound-only per product host (IT to approve).
