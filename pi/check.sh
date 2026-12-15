#!/usr/bin/env bash
set -uo pipefail
cd ~/supabase-project
val() { grep "^$1=" .env | head -n1 | cut -d= -f2-; }
PUB_URL=$(val SUPABASE_PUBLIC_URL)
PUB_KEY=$(val SUPABASE_PUBLISHABLE_KEY)
echo "URL=$PUB_URL"
echo "--- auth health ---"
curl -s -o /dev/null -w '%{http_code}\n' "http://localhost:8001/auth/v1/health"
echo "--- rest ping with publishable key ---"
curl -s "http://localhost:8001/rest/v1/inventory?select=count" \
  -H "apikey: $PUB_KEY" \
  -H "Authorization: Bearer $PUB_KEY"
echo
echo "--- kong status ---"
curl -s -o /dev/null -w '%{http_code}\n' "http://localhost:8001/__/status"
echo "--- studio (dashboard) ---"
curl -s -o /dev/null -w '%{http_code}\n' "http://localhost:8001/"