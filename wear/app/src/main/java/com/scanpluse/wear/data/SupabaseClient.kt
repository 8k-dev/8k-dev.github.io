package com.scanpluse.wear.data

import com.scanpluse.wear.BuildConfig
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * Public Supabase configuration, injected at build time from
 * wear/local.properties or environment variables (see app/build.gradle).
 * Only the publishable/anon key is used; every table is protected by RLS.
 */
object SupabaseConfig {
    val URL: String = BuildConfig.SUPABASE_URL
    val ANON_KEY: String = BuildConfig.SUPABASE_ANON_KEY
}

open class SupabaseException(message: String) : Exception(message)

class UnauthorizedException(message: String) : SupabaseException(message)

/**
 * Minimal Supabase Auth + PostgREST client that talks straight to the cloud
 * from the watch over Wi-Fi / LTE. No phone proxy involved. Read-only: the
 * watch signs in and reads the account's stock; edits happen in the phone app.
 */
class SupabaseClient(
    private val baseUrl: String = SupabaseConfig.URL,
    private val anonKey: String = SupabaseConfig.ANON_KEY,
) {
    private fun encode(value: String): String = URLEncoder.encode(value, "UTF-8")

    private fun request(
        method: String,
        url: String,
        body: String?,
        headers: Map<String, String>,
    ): Pair<Int, String> {
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = method
            conn.connectTimeout = 15_000
            conn.readTimeout = 25_000
            conn.setRequestProperty("apikey", anonKey)
            conn.setRequestProperty("Accept", "application/json")
            headers.forEach { (key, value) -> conn.setRequestProperty(key, value) }
            if (body != null) {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
            val text = stream?.bufferedReader()?.use { it.readText() } ?: ""
            return code to text
        } finally {
            conn.disconnect()
        }
    }

    private fun errorMessage(text: String, fallback: String): String {
        return try {
            val o = JSONObject(text)
            listOf("error_description", "message", "msg", "error")
                .map { o.optString(it) }
                .firstOrNull { it.isNotBlank() }
                ?: fallback
        } catch (_: Exception) {
            if (text.isBlank()) fallback else text.take(160)
        }
    }

    private fun authHeaders(session: Session): Map<String, String> =
        mapOf("Authorization" to "Bearer ${session.accessToken}")

    private fun parseSession(text: String, fallbackEmail: String): Session {
        val o = JSONObject(text)
        val token = o.optString("access_token")
        if (token.isBlank()) throw SupabaseException("No access token returned")
        val user = o.optJSONObject("user")
        val uid = user?.optString("id") ?: ""
        if (uid.isBlank()) throw SupabaseException("No user id returned")
        val email = user?.optString("email").orEmpty().ifBlank { fallbackEmail }
        val expiresIn = o.optLong("expires_in", 3600L)
        return Session(
            email = email,
            userId = uid,
            accessToken = token,
            refreshToken = o.optString("refresh_token"),
            expiresAt = System.currentTimeMillis() + expiresIn * 1000L,
        )
    }

    fun signIn(email: String, password: String): Session {
        val body = JSONObject().put("email", email).put("password", password).toString()
        val (code, text) = request("POST", "$baseUrl/auth/v1/token?grant_type=password", body, emptyMap())
        if (code !in 200..299) throw SupabaseException(errorMessage(text, "Sign in failed ($code)"))
        return parseSession(text, email)
    }

    /** Returns null when Supabase requires email confirmation before a session exists. */
    fun signUp(email: String, password: String): Session? {
        val body = JSONObject().put("email", email).put("password", password).toString()
        val (code, text) = request("POST", "$baseUrl/auth/v1/signup", body, emptyMap())
        if (code !in 200..299) throw SupabaseException(errorMessage(text, "Sign up failed ($code)"))
        if (!text.contains("access_token")) return null
        return parseSession(text, email)
    }

    fun refresh(session: Session): Session {
        if (session.refreshToken.isBlank()) throw UnauthorizedException("Session expired, sign in again")
        val body = JSONObject().put("refresh_token", session.refreshToken).toString()
        val (code, text) = request("POST", "$baseUrl/auth/v1/token?grant_type=refresh_token", body, emptyMap())
        if (code !in 200..299) throw UnauthorizedException(errorMessage(text, "Session expired, sign in again"))
        return parseSession(text, session.email)
    }

    /**
     * Wear pairing sign-in: exchange the 6-digit code shown on the phone for a
     * one-time magic-link token, then verify it to create a fresh session that
     * belongs only to the watch (the phone's session is never shared).
     */
    fun signInWithCode(rawCode: String): Session {
        val code = rawCode.filter { it.isDigit() }
        if (code.length != 6) throw SupabaseException("Enter the 6-digit code from your phone.")
        val body = JSONObject().put("action", "claim").put("code", code).toString()
        val headers = mapOf("Authorization" to "Bearer $anonKey")
        val (claimStatus, claimText) = request(
            "POST", "$baseUrl/functions/v1/wear-pair", body, headers
        )
        if (claimStatus !in 200..299) {
            throw SupabaseException(errorMessage(claimText, "Could not verify the code ($claimStatus)"))
        }
        val claim = JSONObject(claimText)
        val hashedToken = claim.optString("hashedToken")
        val email = claim.optString("email")
        if (hashedToken.isBlank() || email.isBlank()) {
            throw SupabaseException("Could not verify the code. Get a new code and try again.")
        }
        return verifyMagicLink(hashedToken, email)
    }

    private fun verifyMagicLink(tokenHash: String, email: String): Session {
        val body = JSONObject().put("type", "magiclink").put("token_hash", tokenHash).toString()
        val (status, text) = request("POST", "$baseUrl/auth/v1/verify", body, emptyMap())
        if (status !in 200..299) throw SupabaseException(errorMessage(text, "Sign in failed ($status)"))
        return parseSession(text, email)
    }

    fun fetchInventory(session: Session): List<StockItem> {
        val url = "$baseUrl/rest/v1/inventory?select=barcode,item_name,price,quantity" +
            "&user_id=eq.${encode(session.userId)}&order=item_name.asc"
        val (code, text) = request("GET", url, null, authHeaders(session))
        if (code == 401) throw UnauthorizedException("Session expired")
        if (code !in 200..299) throw SupabaseException(errorMessage(text, "Could not load stock ($code)"))
        val arr = JSONArray(text)
        val items = mutableListOf<StockItem>()
        for (i in 0 until arr.length()) {
            val row = arr.optJSONObject(i) ?: continue
            val barcode = row.optString("barcode")
            if (barcode.isBlank()) continue
            items.add(
                StockItem(
                    barcode = barcode,
                    name = row.optString("item_name"),
                    price = row.optDouble("price", 0.0).let { if (it.isNaN()) 0.0 else it },
                    quantity = row.optInt("quantity", 0),
                )
            )
        }
        return items
    }
}
