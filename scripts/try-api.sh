#!/usr/bin/env bash
# Call the data API with a key (Phase 3 manual test).
#   IGW_API_KEY=igw_dev_... scripts/try-api.sh                 list datasets this key can read
#   IGW_API_KEY=igw_dev_... scripts/try-api.sh sales_summary   first page of a dataset
#   IGW_API_KEY=igw_dev_... scripts/try-api.sh sales_summary 'page_size=5&cursor=...'
# The key is read from IGW_API_KEY, not from the command line, so it does not
# end up in your shell history or the process list (T1). Set it with:
#   read -rs IGW_API_KEY && export IGW_API_KEY
# Base URL defaults to the local data API; override with IGW_DATA_API_URL.
set -euo pipefail
: "${IGW_API_KEY:?Set IGW_API_KEY first (read -rs IGW_API_KEY && export IGW_API_KEY)}"
base="${IGW_DATA_API_URL:-http://127.0.0.1:8000}"
path="/v1/datasets${1:+/$1}${2:+?$2}"
curl -sS --noproxy 127.0.0.1,localhost -w '\nHTTP %{http_code}\n' \
  -H @- "$base$path" <<<"Authorization: Bearer $IGW_API_KEY"
