# 🔴 HIT RUN NOW — Supabase Migration

## What This Fixes

The live database is BROKEN. Running `APPLY_MISSING.sql` fixes:
- ❌ Every user shares one inventory (you can't stock the same item)
- ❌ Subscription tokens exposed to customers (they self-activate Pro)
- ❌ Rate limiting broken (functions crash under load)
- ❌ Reorder alerts spamming (no deduplication)

## Instructions — Copy This Exactly

### Step 1: Open Supabase SQL Editor
Go to: https://supabase.com/dashboard/project/rrevdrqnyveofsyvrtty/sql

(Replace with your actual project URL if different)

### Step 2: Paste the Entire File
**Copy the ENTIRE contents of**: `C:\Users\User\Desktop\micro scaner\SupersellScanner\supabase\APPLY_MISSING.sql`  
→ Paste it into the SQL Editor (don't run in chunks — one paste, then run)

### Step 3: Verify Success
After running, you should see: **Success. No rows returned**

The bottom of the file contains **6 verification checks**. All must read `ok`:
- ✅ inventory_user_id
- ✅ subscriptions_provider_order_id
- ✅ rate_limits
- ✅ reorder_alert_state
- ✅ per_user_barcode_index
- ✅ per_user_rls_policy

### Step 4: Set Site URL
After migration runs:
1. Go to your Supabase project dashboard (not SQL editor)
2. **Settings → Database**
3. Click "Edit" on the Site URL field
4. Paste: `https://8k-dev.github.io`
5. Save

### Step 5: Restart App
Reload ScanPluse in browser — verify you can add stock without errors.

---

## Why This Must Happen FIRST

Running social media to a broken site = wasted traffic + bad UX complaints = harder launch

This migration blocks your Pro payment flow, so **do this before any marketing**.

**Estimated time**: 5 minutes

