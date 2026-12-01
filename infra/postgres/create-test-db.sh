#!/bin/sh
# Runs once when the gateway container's data volume is first created.
# Adds a separate database for automated tests so `npm test` never touches
# the database you click around in.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -c "CREATE DATABASE gateway_test OWNER \"$POSTGRES_USER\";"
