# Vision: Integration Gateway (middle platform)

**Problem:** Products built by the business improvement team run on cloud databases, while company data (including SAP-derived data) lives on-prem. Today there is no safe, controlled way for a cloud product to share data with on-prem reporting, or to read approved company data back. Without one, each builder invents their own connection, which IT cannot approve or audit.
**Users:** EA/platform admins (2-3 people) who manage access; product builders (5-15) who integrate their product; product apps themselves (machine callers).
**Today's workaround:** Manual exports, copy-paste, direct database credentials shared in chat.
**Success looks like:**
- Every product connects through one gateway with its own API key and scopes; zero shared database credentials.
- A revoked key stops working within 1 minute (MVP target: immediately).
- Every key change and every data call is in an audit log that IT can review.
- IT security approves the design for a DMZ pilot.
**Not in scope (MVP):** write APIs from products into on-prem (ingestion is pull-only), SAP connectivity, multi-region, public developer portal, billing.
**Business owner:** <name>  **Sponsor:** <name>
**Data sensitivity:** Confidential (it brokers access to company data). MVP uses synthetic data only.
