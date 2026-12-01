# Data contract (example): product_a -> landing   Version 1.0   Owner: <name>

## What is shared
| Table | Grain (one row = ...) | Refresh | Retention |
|---|---|---|---|
| orders | one order | every 15 minutes (puller) | per IT policy |

## Fields (synthetic in MVP)
| Field | Type | Meaning | Nullable | Sensitivity |
|---|---|---|---|---|
| order_id | uuid | Order identifier | no | Internal |
| created_at | timestamptz | When the order was created | no | Internal |
| region | text | Sales region | no | Internal |
| amount | numeric(14,2) | Order value in IDR | no | Confidential |

## Change rules
Adding a field: minor version, tell the gateway owner. Renaming/removing: new version, 30 days notice.
