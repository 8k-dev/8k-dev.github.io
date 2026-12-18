package com.scanpluse.wear.data

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** A stock row as it comes from Supabase's `inventory` table. */
data class StockItem(
    val barcode: String,
    val name: String,
    val price: Double,
    val quantity: Int,
)

/** Small snapshot kept on the watch so we can tell what changed since last check. */
data class SnapshotItem(
    val name: String,
    val quantity: Int,
)

data class Session(
    val email: String,
    val userId: String,
    val accessToken: String,
    val refreshToken: String,
    /** Epoch millis when the access token expires. */
    val expiresAt: Long,
)

/**
 * Local persistence on the watch. Stock itself always comes from Supabase
 * (the app is online-only); the watch only stores the login session, a cached
 * copy of the last fetched stock for display/change detection, and the sync
 * timestamp. No inventory edits happen on the watch.
 */
class SessionStore(context: Context) {
    private val prefs = context.getSharedPreferences("scanpluse_session", Context.MODE_PRIVATE)

    fun load(): Session? {
        val token = prefs.getString("access_token", null) ?: return null
        val uid = prefs.getString("user_id", null) ?: return null
        return Session(
            email = prefs.getString("email", "") ?: "",
            userId = uid,
            accessToken = token,
            refreshToken = prefs.getString("refresh_token", "") ?: "",
            expiresAt = prefs.getLong("expires_at", 0L),
        )
    }

    fun save(session: Session) {
        prefs.edit()
            .putString("email", session.email)
            .putString("user_id", session.userId)
            .putString("access_token", session.accessToken)
            .putString("refresh_token", session.refreshToken)
            .putLong("expires_at", session.expiresAt)
            .apply()
    }

    fun clear() {
        prefs.edit().clear().apply()
    }

    fun lastSync(userId: String): Long = prefs.getLong("last_sync_$userId", 0L)

    fun setLastSync(userId: String, millis: Long) {
        prefs.edit().putLong("last_sync_$userId", millis).apply()
    }

    // ------------------------------------------------------ cached stock ---

    fun loadItems(userId: String): List<StockItem> {
        return try {
            val raw = prefs.getString("items_$userId", null) ?: return emptyList()
            val arr = JSONArray(raw)
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                val barcode = o.optString("barcode")
                if (barcode.isBlank()) return@mapNotNull null
                StockItem(
                    barcode = barcode,
                    name = o.optString("name"),
                    price = o.optDouble("price", 0.0).let { if (it.isNaN()) 0.0 else it },
                    quantity = o.optInt("quantity", 0),
                )
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun saveItems(userId: String, items: List<StockItem>) {
        try {
            val arr = JSONArray()
            items.forEach { item ->
                arr.put(
                    JSONObject()
                        .put("barcode", item.barcode)
                        .put("name", item.name)
                        .put("price", item.price)
                        .put("quantity", item.quantity)
                )
            }
            prefs.edit().putString("items_$userId", arr.toString()).apply()
        } catch (_: Exception) {
        }
    }

    // -------------------------------------------- previous-check snapshot ---

    fun loadSnapshot(userId: String): Map<String, SnapshotItem> {
        return try {
            val raw = prefs.getString("snapshot_$userId", null) ?: return emptyMap()
            val o = JSONObject(raw)
            val result = mutableMapOf<String, SnapshotItem>()
            val keys = o.keys()
            while (keys.hasNext()) {
                val barcode = keys.next()
                val item = o.optJSONObject(barcode) ?: continue
                result[barcode] = SnapshotItem(
                    name = item.optString("name"),
                    quantity = item.optInt("quantity", 0),
                )
            }
            result
        } catch (_: Exception) {
            emptyMap()
        }
    }

    fun saveSnapshot(userId: String, snapshot: Map<String, SnapshotItem>) {
        try {
            val o = JSONObject()
            snapshot.forEach { (barcode, item) ->
                o.put(
                    barcode,
                    JSONObject().put("name", item.name).put("quantity", item.quantity)
                )
            }
            prefs.edit().putString("snapshot_$userId", o.toString()).apply()
        } catch (_: Exception) {
        }
    }
}
