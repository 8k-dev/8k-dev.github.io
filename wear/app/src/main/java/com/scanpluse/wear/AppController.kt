package com.scanpluse.wear

import android.content.Context
import com.scanpluse.wear.data.Session
import com.scanpluse.wear.data.SessionStore
import com.scanpluse.wear.data.StockItem
import com.scanpluse.wear.data.SupabaseClient
import com.scanpluse.wear.data.UnauthorizedException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

sealed interface SyncState {
    data object Idle : SyncState
    data class Working(val message: String) : SyncState
    data class Done(val message: String) : SyncState
    data class Failed(val message: String) : SyncState
}

/**
 * Online-only controller for the watch: the user must sign in with their
 * Supabase account, stock is always fetched from the cloud, and stock alerts
 * are delivered as notifications. No scanning, no selling, no local edits.
 */
class AppController(context: Context) {
    private val app = context.applicationContext
    private val store = SessionStore(app)
    private val api = SupabaseClient()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private val _session = MutableStateFlow(store.load())
    val session: StateFlow<Session?> = _session

    private val _items = MutableStateFlow(_session.value?.let { store.loadItems(it.userId) } ?: emptyList())
    val items: StateFlow<List<StockItem>> = _items

    private val _syncState = MutableStateFlow<SyncState>(SyncState.Idle)
    val syncState: StateFlow<SyncState> = _syncState

    private val _lastSync = MutableStateFlow(_session.value?.let { store.lastSync(it.userId) } ?: 0L)
    val lastSync: StateFlow<Long> = _lastSync

    init {
        StockAlerts.ensureChannel(app)
        if (_session.value != null) refresh()
    }

    // ----------------------------------------------------------------- auth ---

    /** Signs the watch in with the one-time 6-digit code shown on the phone. */
    fun signInWithCode(code: String) {
        if (code.filter { it.isDigit() }.length != 6) {
            _syncState.value = SyncState.Failed("Enter the 6-digit code from your phone.")
            return
        }
        if (_syncState.value is SyncState.Working) return
        _syncState.value = SyncState.Working("Signing in…")
        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) { api.signInWithCode(code) }
                store.save(result)
                _session.value = result
                _items.value = store.loadItems(result.userId)
                _lastSync.value = store.lastSync(result.userId)
                StockCheckScheduler.schedule(app)
                refresh()
            } catch (e: Exception) {
                _syncState.value = SyncState.Failed(friendlyError(e))
            }
        }
    }

    fun signOut() {
        store.clear()
        StockCheckScheduler.cancel(app)
        _session.value = null
        _items.value = emptyList()
        _lastSync.value = 0L
        _syncState.value = SyncState.Idle
    }

    // ----------------------------------------------------------------- sync ---

    /** Fetches the latest stock from Supabase and notifies about changes. */
    fun refresh() {
        // Reload from disk: the background worker may have refreshed tokens.
        val current = store.load()
        if (current == null) {
            if (_session.value != null) {
                _session.value = null
                _items.value = emptyList()
                _syncState.value = SyncState.Failed("Session expired. Sign in again.")
            }
            return
        }
        if (_syncState.value is SyncState.Working) return
        _syncState.value = SyncState.Working("Checking stock…")
        scope.launch {
            try {
                val outcome = withContext(Dispatchers.IO) {
                    StockSynchronizer(app, api = api, store = store).sync(current)
                }
                _session.value = outcome.session
                _items.value = outcome.items
                _lastSync.value = store.lastSync(outcome.session.userId)
                _syncState.value = SyncState.Done(
                    when (outcome.lines.size) {
                        0 -> "Up to date"
                        1 -> "1 alert"
                        else -> "${outcome.lines.size} alerts"
                    }
                )
            } catch (_: UnauthorizedException) {
                store.clear()
                StockCheckScheduler.cancel(app)
                _session.value = null
                _items.value = emptyList()
                _syncState.value = SyncState.Failed("Session expired. Sign in again.")
            } catch (e: Exception) {
                _syncState.value = SyncState.Failed(friendlyError(e))
            }
        }
    }

    private fun friendlyError(e: Exception): String {
        val raw = e.message ?: ""
        return when {
            raw.contains("Unable to resolve host", ignoreCase = true) ||
                raw.contains("Failed to connect", ignoreCase = true) ||
                raw.contains("timeout", ignoreCase = true) ||
                e is java.net.UnknownHostException ||
                e is java.net.ConnectException ||
                e is java.net.SocketTimeoutException ->
                "No connection. ScanPluse needs Wi-Fi or LTE to sync your stock."
            raw.contains("function was not found", ignoreCase = true) ||
                raw.contains("Function not found", ignoreCase = true) ->
                "Watch pairing is not set up on the server yet."
            raw.isNotBlank() -> raw
            else -> "Something went wrong. Try again."
        }
    }
}
