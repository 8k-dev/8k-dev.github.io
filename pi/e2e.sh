#!/usr/bin/env bash
set -uo pipefail
cd ~/supabase-project
val() { grep "^$1=" .env | head -n1 | cut -d= -f2-; }
PUB_KEY=$(val SUPABASE_PUBLISHABLE_KEY)
BASE=http://localhost:8001

echo "--- auth health (with key) ---"
curl -s -o /dev/null -w '%{http_code}\n' "$BASE/auth/v1/health" -H "apikey: $PUB_KEY"

EMAIL="test-$(date +%s)@example.com"
echo "--- signup $EMAIL ---"
SIGNUP=$(curl -s -X POST "$BASE/auth/v1/signup" \
  -H "apikey: $PUB_KEY" -H "Content-Type: application/json" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"supersecret1\"}")
echo "$SIGNUP" | head -c 300; echo

echo "--- signin ---"
TOKEN=$(curl -s -X POST "$BASE/auth/v1/token?grant_type=password" \
  -H "apikey: $PUB_KEY" -H "Content-Type: application/json" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"supersecret1\"}")
echo "$TOKEN" | head -c 200; echo
AT=$(echo "$TOKEN" | grep -o '"access_token":"[^"]*"' | head -1 | cut -d'"' -f4)
if [ -n "$AT" ]; then
  echo "--- insert inventory (authenticated) ---"
  curl -s -X POST "$BASE/rest/v1/inventory" \
    -H "apikey: $PUB_KEY" -H "Authorization: Bearer $AT" -H "Content-Type: application/json" \
    -d '{"barcode":"test-e2e","item_name":"E2E Test Item","price":9.99,"quantity":5}'
  echo
  echo "--- read inventory (authenticated) ---"
  curl -s "$BASE/rest/v1/inventory?select=barcode,item_name,price,quantity" \
    -H "apikey: $PUB_KEY" -H "Authorization: Bearer $AT"
  echo
  echo "--- cleanup: delete test row ---"
  curl -s -X DELETE "$BASE/rest/v1/inventory?barcode=eq.test-e2e" \
    -H "apikey: $PUB_KEY" -H "Authorization: Bearer $AT" -o /dev/null -w '%{http_code}\n'
else
  echo "sign-in failed (likely confirmation required)"
fi