package com.scanpluse.wear.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.ScalingLazyListScope
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState

/** Design tokens shared with the phone app's dark indigo theme. */
object C {
    val bg = Color(0xFF05070D)
    val surface = Color(0xFF131826)
    val surfaceStrong = Color(0xFF1B2235)
    val border = Color(0x24FFFFFF)
    val text = Color(0xFFF4F6FB)
    val dim = Color(0xFF98A2B3)
    val accent = Color(0xFF6366F1)
    val accentText = Color(0xFFA5B4FC)
    val success = Color(0xFF34D399)
    val danger = Color(0xFFFB7185)
    val warning = Color(0xFFFBBF24)
}

@Composable
fun Txt(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = C.text,
    size: Int = 13,
    weight: FontWeight = FontWeight.Normal,
    align: TextAlign = TextAlign.Center,
    maxLines: Int = 3,
) {
    BasicText(
        text = text,
        modifier = modifier,
        style = TextStyle(
            color = color,
            fontSize = size.sp,
            fontWeight = weight,
            textAlign = align,
            lineHeight = (size * 1.25f).sp,
        ),
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
    )
}

@Composable
fun PillButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    bg: Color = C.surface,
    fg: Color = C.text,
    border: Color = C.border,
    enabled: Boolean = true,
    fontSize: Int = 14,
    height: Dp? = null,
) {
    val shape = RoundedCornerShape(50)
    Column(
        modifier = modifier
            .then(if (height != null) Modifier.height(height) else Modifier)
            .clip(shape)
            .background(if (enabled) bg else C.surface)
            .border(1.dp, border, shape)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 7.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Txt(
            text,
            color = if (enabled) fg else C.dim,
            size = fontSize,
            weight = FontWeight.SemiBold,
            maxLines = 1,
        )
        if (subtitle != null) {
            Txt(subtitle, color = C.dim, size = 10, maxLines = 1)
        }
    }
}

/** Non-interactive rounded row used for the alert and stock lists. */
@Composable
fun InfoPill(
    text: String,
    subtitle: String? = null,
    modifier: Modifier = Modifier,
    fg: Color = C.text,
    bg: Color = C.surface,
    border: Color = C.border,
    fontSize: Int = 13,
) {
    val shape = RoundedCornerShape(50)
    Column(
        modifier = modifier
            .clip(shape)
            .background(bg)
            .border(1.dp, border, shape)
            .padding(horizontal = 10.dp, vertical = 7.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Txt(text, color = fg, size = fontSize, weight = FontWeight.SemiBold, maxLines = 1)
        if (subtitle != null) {
            Txt(subtitle, color = C.dim, size = 10, maxLines = 1)
        }
    }
}

/** Round-screen friendly scrolling list used by the screens. */
@Composable
fun WatchList(content: ScalingLazyListScope.() -> Unit) {
    val state = rememberScalingLazyListState()
    ScalingLazyColumn(
        state = state,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(top = 28.dp, bottom = 26.dp, start = 8.dp, end = 8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        content = content,
    )
}

@Composable
fun WatchField(
    value: String,
    placeholder: String,
    onValueChange: (String) -> Unit,
    isPassword: Boolean = false,
    keyboardType: KeyboardType = KeyboardType.Text,
) {
    val shape = RoundedCornerShape(14.dp)
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        singleLine = true,
        visualTransformation = if (isPassword) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType, imeAction = ImeAction.Done),
        textStyle = TextStyle(color = C.text, fontSize = 13.sp, textAlign = TextAlign.Center),
        cursorBrush = SolidColor(C.accentText),
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(C.surface)
            .border(1.dp, C.border, shape)
            .padding(horizontal = 10.dp, vertical = 9.dp),
        decorationBox = { inner ->
            Box(contentAlignment = Alignment.Center) {
                if (value.isEmpty()) Txt(placeholder, size = 13, color = C.dim, maxLines = 1)
                inner()
            }
        },
    )
}
