package com.scanpluse.wear

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.core.view.WindowCompat
import com.scanpluse.wear.ui.WearApp

class MainActivity : ComponentActivity() {
    private lateinit var controller: AppController

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        controller = AppController(applicationContext)
        setContent {
            WearApp(controller)
        }
    }

    override fun onResume() {
        super.onResume()
        // Pick up changes (or a session refreshed by the background worker)
        // whenever the user opens the app.
        if (::controller.isInitialized) controller.refresh()
    }
}
