package com.scanpluse.wear.ui

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.scanpluse.wear.AppController
import com.scanpluse.wear.LOW_STOCK_THRESHOLD
import com.scanpluse.wear.StockAlerts
import com.scanpluse.wear.SyncState
import com.scanpluse.wear.data.Session
import com.scanpluse.wear.data.StockItem
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
fun WearApp(controller: AppController) {
    val session by controller.session.collectAsState()
    val items by controller.items.collectAsState()
    val syncState by controller.syncState.collectAsState()
    val lastSync by controller.lastSync.collectAsState()

    Box(Modifier.fillMaxSize().background(C.bg)) {
        val current = session
        if (current == null) {
            SignInScreen(
                syncState = syncState,
                onSubmit = { code -> controller.signInWithCode(code) },
            )
        } else {
            HomeScreen(
                session = current,
                items = items,
                syncState = syncState,
                lastSync = lastSync,
                onRefresh = { controller.refresh() },
                onSignOut = { controller.signOut() },
            )
        }
    }
}

// ---------------------------------------------------------------- sign in ---

@Composable
private fun SignInScreen(
    syncState: SyncState,
    onSubmit: (String) -> Unit,
) {
    var code by remember { mutableStateOf("") }
    val working = syncState is SyncState.Working

    fun press(key: String) {
        if (working) return
        if (key == "⌫") {
            code = code.dropLast(1)
        } else if (code.length < 6) {
            code += key
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(top = 18.dp, bottom = 18.dp, start = 10.dp, end = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Txt("ScanPluse", size = 18, weight = FontWeight.Bold)
        Txt(
            "On your phone open ScanPluse → Settings →\n\"Pair Wear OS watch\" to get a 6-digit code.",
            size = 10,
            color = C.dim,
            maxLines = 3,
        )

        Row(
            modifier = Modifier.padding(top = 2.dp),
            horizontalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            for (index in 0 until 6) {
                val digit = code.getOrNull(index)?.toString() ?: ""
                val shape = RoundedCornerShape(8.dp)
                Box(
                    modifier = Modifier
                        .size(26.dp)
                        .clip(shape)
                        .background(C.surface)
                        .border(
                            1.dp,
                            if (index == code.length && code.length < 6 && !working) C.accentText else C.border,
                            shape,
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    Txt(digit, size = 15, weight = FontWeight.Bold, maxLines = 1)
                }
            }
        }

        SyncStatus(syncState)

        val rows = listOf(
            listOf("1", "2", "3"),
            listOf("4", "5", "6"),
            listOf("7", "8", "9"),
            listOf("", "0", "⌫"),
        )
        rows.forEach { row ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                row.forEach { key ->
                    if (key.isEmpty()) {
                        Spacer(Modifier.weight(1f))
                    } else {
                        PillButton(
                            key,
                            { press(key) },
                            Modifier.weight(1f),
                            height = 27.dp,
                            fontSize = 15,
                            bg = C.surface,
                            fg = if (key == "⌫") C.warning else C.text,
                            enabled = !working,
                        )
                    }
                }
            }
        }

        PillButton(
            if (working) "Signing in…" else "Sign in",
            { onSubmit(code) },
            Modifier.fillMaxWidth().padding(top = 2.dp),
            bg = C.accent,
            fg = Color.White,
            border = Color.Transparent,
            fontSize = 13,
            enabled = !working && code.length == 6,
        )
    }
}

// ------------------------------------------------------------------- home ---

@Composable
private fun HomeScreen(
    session: Session,
    items: List<StockItem>,
    syncState: SyncState,
    lastSync: Long,
    onRefresh: () -> Unit,
    onSignOut: () -> Unit,
) {
    val context = LocalContext.current
    var notificationsGranted by remember { mutableStateOf(StockAlerts.canPostNotifications(context)) }
    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted -> notificationsGranted = granted }

    val outOfStock = items.filter { it.quantity <= 0 }
        .sortedBy { it.name.ifBlank { it.barcode }.lowercase() }
    val lowStock = items.filter { it.quantity in 1..LOW_STOCK_THRESHOLD }
        .sortedBy { it.quantity }
    val normal = items.filter { it.quantity > LOW_STOCK_THRESHOLD }
        .sortedBy { it.name.ifBlank { it.barcode }.lowercase() }
    val alerts = outOfStock + lowStock

    WatchList {
        item {
            Column(
                Modifier.fillMaxWidth().padding(bottom = 2.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Txt("ScanPluse", size = 20, weight = FontWeight.Bold)
                Txt(session.email, size = 10, color = C.dim, maxLines = 1)
            }
        }
        item {
            Txt(
                "${items.size} items · ${alerts.size} alert${if (alerts.size == 1) "" else "s"}",
                size = 11,
                color = if (alerts.isEmpty()) C.accentText else C.warning,
                maxLines = 1,
            )
        }
        item {
            Txt(
                "Updated: " + if (lastSync == 0L) "never" else formatTime(lastSync),
                size = 10,
                color = C.dim,
                maxLines = 1,
            )
        }

        if (!notificationsGranted) {
            item {
                PillButton(
                    "Turn on notifications",
                    {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                        }
                    },
                    Modifier.fillMaxWidth(),
                    bg = C.surfaceStrong,
                    fg = C.warning,
                    fontSize = 12,
                )
            }
        }

        item { SyncStatus(syncState) }

        item {
            PillButton(
                "Refresh now",
                onRefresh,
                Modifier.fillMaxWidth(),
                bg = C.accent,
                fg = Color.White,
                border = Color.Transparent,
                enabled = syncState !is SyncState.Working,
            )
        }

        if (alerts.isNotEmpty()) {
            item {
                Txt("Alerts", size = 12, weight = FontWeight.SemiBold, color = C.dim, maxLines = 1)
            }
            items(count = alerts.size) { index ->
                val item = alerts[index]
                val name = item.name.ifBlank { item.barcode }
                if (item.quantity <= 0) {
                    InfoPill(
                        text = name,
                        subtitle = "Out of stock",
                        modifier = Modifier.fillMaxWidth(),
                        fg = C.danger,
                        border = Color(0x55FB7185),
                    )
                } else {
                    InfoPill(
                        text = name,
                        subtitle = "Low stock · ${item.quantity} left",
                        modifier = Modifier.fillMaxWidth(),
                        fg = C.warning,
                        border = Color(0x55FBBF24),
                    )
                }
            }
        } else if (items.isNotEmpty()) {
            item {
                Box(Modifier.fillMaxWidth().padding(top = 4.dp)) {
                    Txt("All stock levels look good.", size = 11, color = C.success)
                }
            }
        }

        if (items.isEmpty()) {
            item {
                Box(Modifier.fillMaxWidth().padding(top = 8.dp)) {
                    Txt(
                        "No stock found for this account yet. Add items in the ScanPluse phone app, then refresh.",
                        size = 11,
                        color = C.dim,
                    )
                }
            }
        }

        if (normal.isNotEmpty()) {
            item {
                Txt("In stock", size = 12, weight = FontWeight.SemiBold, color = C.dim, maxLines = 1)
            }
            items(count = normal.size) { index ->
                val item = normal[index]
                InfoPill(
                    text = item.name.ifBlank { item.barcode },
                    subtitle = "${item.quantity} in stock",
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }

        item {
            PillButton(
                "Sign out",
                onSignOut,
                Modifier.fillMaxWidth().padding(top = 6.dp),
                bg = Color.Transparent,
                fg = C.danger,
                border = Color.Transparent,
                fontSize = 12,
            )
        }
    }
}

@Composable
private fun SyncStatus(state: SyncState) {
    val text: String
    val color: Color
    when (state) {
        SyncState.Idle -> return
        is SyncState.Working -> {
            text = state.message
            color = C.accentText
        }
        is SyncState.Done -> {
            text = state.message
            color = C.success
        }
        is SyncState.Failed -> {
            text = state.message
            color = C.danger
        }
    }
    Txt(text, size = 11, color = color, maxLines = 3)
}

private fun formatTime(millis: Long): String =
    SimpleDateFormat("dd MMM HH:mm", Locale.getDefault()).format(Date(millis))
