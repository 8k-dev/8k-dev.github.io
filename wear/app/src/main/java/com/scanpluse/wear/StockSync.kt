package com.scanpluse.wear

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.scanpluse.wear.data.Session
import com.scanpluse.wear.data.SessionStore
import com.scanpluse.wear.data.SnapshotItem
import com.scanpluse.wear.data.StockItem
import com.scanpluse.wear.data.SupabaseClient
import com.scanpluse.wear.data.UnauthorizedException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.TimeUnit

/** Stock alerts are raised when an item is at or below this quantity. */
const val LOW_STOCK_THRESHOLD = 5

/**
 * Turns the difference between two stock checks into short, watch-friendly
 * alert lines.
 */
fun buildAlertLines(previous: Map<String, SnapshotItem>, current: List<StockItem>): List<String> {
    val lines = mutableListOf<String>()
    val firstCheck = previous.isEmpty()
    val currentBarcodes = current.map { it.barcode }.toSet()

    for (item in current) {
        val name = item.name.ifBlank { item.barcode }
        val prev = previous[item.barcode]

        if (firstCheck) {
            // Don't announce every existing product on the first check; only
            // surface the ones that need attention right now.
            when {
                item.quantity <= 0 -> lines.add("Out of stock: $name")
                item.quantity <= LOW_STOCK_THRESHOLD -> lines.add("Low stock: $name (${item.quantity} left)")
            }
            continue
        }

        if (prev == null) {
            lines.add(
                when {
                    item.quantity <= 0 -> "Out of stock: $name"
                    item.quantity <= LOW_STOCK_THRESHOLD -> "Low stock: $name (${item.quantity} left)"
                    else -> "New item: $name (${item.quantity} in stock)"
                }
            )
            continue
        }

        val wasOut = prev.quantity <= 0
        val nowOut = item.quantity <= 0
        when {
            nowOut && !wasOut -> lines.add("Out of stock: $name")
            nowOut -> Unit // Still out of stock: already alerted earlier.
            wasOut -> lines.add("Back in stock: $name (${item.quantity} left)")
            item.quantity <= LOW_STOCK_THRESHOLD && prev.quantity > LOW_STOCK_THRESHOLD ->
                lines.add("Low stock: $name (${item.quantity} left)")
            item.quantity != prev.quantity -> lines.add(
                if (item.quantity > prev.quantity) {
                    "Restocked: $name (${prev.quantity} → ${item.quantity})"
                } else {
                    "Stock down: $name (${prev.quantity} → ${item.quantity})"
                }
            )
        }
    }

    if (!firstCheck) {
        for ((barcode, prev) in previous) {
            if (barcode !in currentBarcodes) {
                lines.add("Removed: ${prev.name.ifBlank { barcode }}")
            }
        }
    }
    return lines
}

/** Posts stock alerts as Wear OS notifications. */
object StockAlerts {
    const val CHANNEL_ID = "stock_alerts"
    const val NOTIFICATION_ID = 1001

    fun canPostNotifications(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return ContextCompat.checkSelfPermission(
            context, Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
    }

    fun ensureChannel(context: Context) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Stock alerts",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "Out of stock, low stock and stock change alerts from ScanPluse Cloud"
            enableVibration(true)
            lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
        }
        manager.createNotificationChannel(channel)
    }

    fun notify(context: Context, lines: List<String>): Boolean {
        if (lines.isEmpty()) return false
        ensureChannel(context)
        if (!canPostNotifications(context)) return false

        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pending = PendingIntent.getActivity(
            context, 0, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val title = "ScanPluse stock"
        val summary = if (lines.size == 1) lines[0] else "${lines.size} stock alerts"
        val bigText = buildString {
            lines.take(6).forEach { appendLine(it) }
            if (lines.size > 6) append("+${lines.size - 6} more")
        }.trim()
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_stock)
            .setContentTitle(title)
            .setContentText(summary)
            .setStyle(NotificationCompat.BigTextStyle().bigText(bigText))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(pending)
            .setAutoCancel(true)
            .setOnlyAlertOnce(false)
            .setNumber(lines.size)
            .build()

        return try {
            NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, notification)
            true
        } catch (_: SecurityException) {
            false
        }
    }
}

/** Fetches stock from Supabase, updates the local cache and raises alerts. */
class StockSynchronizer(
    private val context: Context,
    private val api: SupabaseClient = SupabaseClient(),
    private val store: SessionStore = SessionStore(context),
) {
    data class Outcome(
        val session: Session,
        val items: List<StockItem>,
        val lines: List<String>,
    )

    /** Blocking network call: run on an IO dispatcher. */
    fun sync(session: Session, notify: Boolean = true): Outcome {
        var current = session
        if (current.expiresAt in 1 until System.currentTimeMillis() + 60_000L) {
            current = api.refresh(current)
            store.save(current)
        }
        val items = try {
            api.fetchInventory(current)
        } catch (_: UnauthorizedException) {
            current = api.refresh(current)
            store.save(current)
            api.fetchInventory(current)
        }

        val previous = store.loadSnapshot(current.userId)
        val lines = buildAlertLines(previous, items)
        val snapshot = items.associate { it.barcode to SnapshotItem(it.name, it.quantity) }
        store.saveSnapshot(current.userId, snapshot)
        store.saveItems(current.userId, items)
        store.setLastSync(current.userId, System.currentTimeMillis())

        if (notify && lines.isNotEmpty()) StockAlerts.notify(context, lines)
        return Outcome(current, items, lines)
    }
}

/** Keeps checking Supabase in the background even when the app is closed. */
class StockCheckWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val store = SessionStore(applicationContext)
        val session = store.load() ?: return@withContext Result.success()
        try {
            StockSynchronizer(applicationContext, store = store).sync(session)
            Result.success()
        } catch (_: UnauthorizedException) {
            // Refresh token is no longer valid: ask the user to sign in again.
            store.clear()
            StockAlerts.notify(
                applicationContext,
                listOf("Session expired. Open ScanPluse and sign in again."),
            )
            Result.success()
        } catch (_: Exception) {
            if (runAttemptCount < 3) Result.retry() else Result.success()
        }
    }
}

object StockCheckScheduler {
    private const val WORK_NAME = "scanpluse_stock_check"

    fun schedule(context: Context) {
        val request = PeriodicWorkRequestBuilder<StockCheckWorker>(15, TimeUnit.MINUTES)
            .setConstraints(
                Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build()
            )
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            WORK_NAME, ExistingPeriodicWorkPolicy.UPDATE, request
        )
    }

    fun cancel(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
    }
}
