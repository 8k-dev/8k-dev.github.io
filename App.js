import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  ActivityIndicator,
  TouchableOpacity,
  FlatList,
  Modal,
  Alert,
  StatusBar,
  Keyboard,
  Dimensions,
  Platform,
  Linking,
  Switch,
  ScrollView,
  KeyboardAvoidingView,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useAudioPlayer } from 'expo-audio';
import { createClient } from '@supabase/supabase-js';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Animatable from 'react-native-animatable';
import { BlurView } from 'expo-blur';
import * as WebBrowser from 'expo-web-browser';
import { getAdConfig } from './adConfig';
import AdBanner from './AdBanner';
import AdInterstitial from './AdInterstitial';

const { width, height } = Dimensions.get('window');

// Define physical box dimensions & screen location
const BOX_WIDTH = 264;
const BOX_HEIGHT = 168;

// ---------------------------------------------------------------------------
// Design tokens. One place to shift the whole look: surfaces are translucent
// layers over a near-black canvas, with a single indigo accent.
// ---------------------------------------------------------------------------
const T = {
  bg: '#05070D',
  surface: 'rgba(255,255,255,0.045)',
  surfaceStrong: 'rgba(255,255,255,0.075)',
  border: 'rgba(255,255,255,0.09)',
  borderStrong: 'rgba(255,255,255,0.16)',
  text: '#F4F6FB',
  textDim: '#98A2B3',
  textFaint: '#6B7280',
  accent: '#6366F1',
  accentSoft: 'rgba(99,102,241,0.16)',
  accentBorder: 'rgba(129,140,248,0.38)',
  accentText: '#A5B4FC',
  success: '#34D399',
  successSoft: 'rgba(52,211,153,0.14)',
  danger: '#FB7185',
  dangerSoft: 'rgba(251,113,133,0.14)',
  warning: '#FBBF24',
};

// Public configuration only. The publishable/anon key is safe to ship only
// because every table is protected by RLS; never put a service-role key here.
// Set these in .env.production locally and in EAS environment variables for builds.
const SUPABASE_URL =
  process.env.EXPO_PUBLIC_SUPABASE_URL || 'https://rrevdrqnyveofsyvrtty.supabase.co';
const SUPABASE_ANON_KEY =
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ||
  'sb_publishable_I9ufFAro4p2TknfrqrieOQ_o2j-d6Ge';

const BARCODE_TYPES = [
  'qr',
  'ean13',
  'ean8',
  'upc_a',
  'upc_e',
  'code39',
  'code93',
  'code128',
  'codabar',
  'itf14',
  'pdf417',
  'aztec',
  'datamatrix',
];

// Lightweight UI sounds for web/PWA (native uses expo-audio)
const __uiAudio = { ctx: null };
function playUiSound(kind = 'tap') {
  if (Platform.OS !== 'web') return;
  try {
    if (typeof window === 'undefined') return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!__uiAudio.ctx) __uiAudio.ctx = new Ctx();
    const ctx = __uiAudio.ctx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    const now = ctx.currentTime;
    const presets = {
      tap:     { f: 520, f2: 260, d: 0.08, v: 0.06, t: 'sine' },
      success: { f: 660, f2: 990, d: 0.16, v: 0.07, t: 'sine' },
      add:     { f: 440, f2: 660, d: 0.10, v: 0.06, t: 'triangle' },
      error:   { f: 220, f2: 140, d: 0.18, v: 0.06, t: 'sawtooth' },
      scan:    { f: 880, f2: 1320, d: 0.10, v: 0.05, t: 'sine' },
    };
    const p = presets[kind] || presets.tap;
    o.type = p.t;
    o.frequency.setValueAtTime(p.f, now);
    o.frequency.exponentialRampToValueAtTime(Math.max(40, p.f2), now + p.d);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(p.v, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, now + p.d);
    o.connect(g); g.connect(ctx.destination);
    o.start(now); o.stop(now + p.d + 0.02);
  } catch (_) {}
}

// Web push (PWA notifications). The VAPID public key is safe to ship in the bundle.
const VAPID_PUBLIC_KEY =
  'BAaKLHyw53W1hLlqjtbDVklJZBjBlZ_QNN4mAuIeMxrQ-dEIW1mCqDxquhrGmLlXfeh7wT45O6z2IOMrtYlqF7s';

function webPushSupported() {
  return (
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    typeof Notification !== 'undefined'
  );
}

// iOS/iPadOS only delivers web push to an installed (Home Screen) PWA.
function isInstalledPwa() {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return false;
  try {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches ||
      window.matchMedia('(display-mode: minimal-ui)').matches ||
      window.navigator.standalone === true
    );
  } catch (_) {
    return false;
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

// Hosted payment page (Supabase Edge Function). The link you share with buyers.
const PAYMENT_PAGE_BASE = `${SUPABASE_URL}/functions/v1/payment-page`;

// Surfboard Payments (Supabase Edge Function). Creates the order server-side and
// returns a Surfboard-hosted checkout link. Card details never reach this app.
// Returns 503 `not_configured` until the Surfboard secrets are set — the Sell
// tab then falls back to the manual payment link above.
const SURFBOARD_CHECKOUT_URL = `${SUPABASE_URL}/functions/v1/surfboard-checkout`;

// Feature flag: the Sell tab (scan-to-cart, checkout, card payments).
// Set to false to remove the tab from the bottom bar. The Sell screen code
// stays in place, so flipping this back to true restores it.
const SELL_TAB_ENABLED = false;

// Local sync tracking (last sync timestamp + recent sync log, shown on the Vault).
const LAST_SYNC_KEY = 'last_sync';
const SYNC_LOG_KEY = 'sync_log';
const REORDER_NOTIFIED_KEY = 'reorder_notified';

// Anonymous telemetry (crash + daily usage reports to your email via Edge Function).
const TELEMETRY_URL = `${SUPABASE_URL}/functions/v1/telemetry`;
const USAGE_REPORT_KEY = 'last_usage_report';

// Grok (xAI) chat assistant. The xAI API key lives only in the Edge Function
// secret, never in this bundle.
const GROK_CHAT_URL = `${SUPABASE_URL}/functions/v1/grok-chat`;

// Opening message shown the first time the assistant panel is opened.
const GROK_GREETING =
  "Hi! I'm your Grok assistant. Ask me about your stock, prices or sales \u2014 for example \"what's low on stock?\" or \"what's my total inventory value?\".";

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    storage: AsyncStorage,
    persistSession: true,
    autoRefreshToken: true,
  },
});

// Turn a Supabase auth error into something a shop owner can act on.
// Supabase returns "Invalid login credentials" for a wrong email OR a wrong
// password on purpose, so it must not say which one was wrong.
function describeAuthError(e) {
  const raw = (e && (e.message || e.error_description || e.msg)) || '';
  const msg = String(raw).toLowerCase();

  if (msg.includes('invalid login credentials')) {
    return 'Incorrect email or password. Please check both and try again.';
  }
  if (msg.includes('email not confirmed')) {
    return 'Please confirm your email address first — check your inbox.';
  }
  if (msg.includes('user already registered') || msg.includes('already been registered')) {
    return 'That email already has an account. Switch to Sign In below.';
  }
  if (msg.includes('password should be at least') || msg.includes('password is too short')) {
    return 'Your password must be at least 6 characters.';
  }
  if (msg.includes('unable to validate email') || msg.includes('invalid email')) {
    return 'That email address does not look right.';
  }
  if (msg.includes('for security purposes') || msg.includes('rate limit') || msg.includes('too many')) {
    return 'Too many attempts. Wait a minute, then try again.';
  }
  if (msg.includes('failed to fetch') || msg.includes('network') || msg.includes('timeout')) {
    return 'Cannot reach the server. Check your internet connection.';
  }
  return raw || 'Something went wrong. Please try again.';
}

// The live database may still be running the pre-migration schema: no
// `user_id` column and no (user_id, barcode) unique index. These error codes
// mean "not migrated yet", so the write can be retried with the legacy
// barcode-only shape instead of failing in the user's face.
function isSchemaNotMigrated(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return (
    code === '42703' || // undefined_column
    code === '42P10' || // no unique constraint matching ON CONFLICT
    code === 'PGRST204' ||
    msg.includes('user_id') ||
    msg.includes('no unique or exclusion constraint')
  );
}

// Plain-language reason for a failed stock save.
function describeSaveError(e) {
  const msg = String((e && e.message) || '').toLowerCase();
  if (msg.includes('duplicate key') || msg.includes('unique constraint')) {
    return 'This barcode is already in your stock. Open it from the Vault to change the quantity.';
  }
  if (msg.includes('row-level security') || msg.includes('permission denied')) {
    return 'You are not allowed to change this item. Sign out, sign back in, and try again.';
  }
  if (msg.includes('failed to fetch') || msg.includes('network') || msg.includes('timeout')) {
    return 'Cannot reach the server, so the item was not saved. Check your connection and try again.';
  }
  return (e && e.message) || 'Please try again.';
}

// react-native-web ignores the buttons array in Alert.alert(), so a yes/no
// confirmation has to go through window.confirm() on the web. On native the
// Alert dialog is used as usual.
function confirmAction(title, message, confirmLabel = 'Delete') {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
    try {
      return Promise.resolve(window.confirm(`${title}\n\n${message}`));
    } catch (_) {
      return Promise.resolve(true);
    }
  }

  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: confirmLabel, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    );
  });
}

// Dimmed scanner overlay with a cut-out frame and four corner brackets.
function ScanOverlay({ xMin, yMin, xMax, yMax, accent = T.accent, label }) {
  return (
    <>
      <View
        pointerEvents="none"
        style={[styles.scanDim, { top: 0, left: 0, right: 0, height: Math.max(0, yMin) }]}
      />
      <View
        pointerEvents="none"
        style={[styles.scanDim, { top: yMax, left: 0, right: 0, bottom: 0 }]}
      />
      <View
        pointerEvents="none"
        style={[styles.scanDim, { top: yMin, left: 0, width: Math.max(0, xMin), height: yMax - yMin }]}
      />
      <View
        pointerEvents="none"
        style={[styles.scanDim, { top: yMin, left: xMax, right: 0, height: yMax - yMin }]}
      />

      <View pointerEvents="none" style={[styles.scanTargetBox, { top: yMin, left: xMin }]}>
        <View style={[styles.scanCorner, { top: -2, left: -2, borderTopWidth: 3, borderLeftWidth: 3, borderTopLeftRadius: 20, borderColor: accent }]} />
        <View style={[styles.scanCorner, { top: -2, right: -2, borderTopWidth: 3, borderRightWidth: 3, borderTopRightRadius: 20, borderColor: accent }]} />
        <View style={[styles.scanCorner, { bottom: -2, left: -2, borderBottomWidth: 3, borderLeftWidth: 3, borderBottomLeftRadius: 20, borderColor: accent }]} />
        <View style={[styles.scanCorner, { bottom: -2, right: -2, borderBottomWidth: 3, borderRightWidth: 3, borderBottomRightRadius: 20, borderColor: accent }]} />
        <View style={[styles.scanBeam, { backgroundColor: accent }]} />
      </View>

      {label ? (
        <View pointerEvents="none" style={[styles.scanHint, { top: yMin - 48 }]}>
          <Text style={styles.scanHintText}>{label}</Text>
        </View>
      ) : null}
    </>
  );
}

export default function App() {
  const [session, setSession] = useState(null);
  const [activeTab, setActiveTab] = useState('scanner');

  const [permission, requestPermission] = useCameraPermissions();

  const [cameraError, setCameraError] = useState(null);

  // Browsers hand out a low default stream (~640x480) to getUserMedia, which
  // looks blurry on phones and makes small barcodes harder to decode. Once the
  // preview is live, ask the track for a bit more resolution. `ideal` keeps it
  // a preference: devices that can't do it simply keep their current size.
  const boostWebCameraResolution = () => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    try {
      const videos = Array.from(document.querySelectorAll('video'));
      const video = videos.find((v) => v.srcObject);
      const track = video?.srcObject?.getVideoTracks?.()[0];
      if (!track || typeof track.applyConstraints !== 'function') return;
      track
        .applyConstraints({
          width: { ideal: 1280 },
          height: { ideal: 720 },
        })
        .catch(() => {});
    } catch {
      // Resolution is a nice-to-have; never break the camera over it.
    }
  };

  const handleCameraReady = () => {
    setCameraError(null);
    boostWebCameraResolution();
  };

  const handleCameraError = (err) => {
    setCameraError(err?.message || 'Camera failed to start');
  };

  // Center the scan frame on the device screen. Using the full window size
  // (not the camera area, which the bottom tab bar shrinks) keeps the frame
  // exactly in the middle of the display.
  const BOX_X_MIN = (width - BOX_WIDTH) / 2;
  const BOX_X_MAX = BOX_X_MIN + BOX_WIDTH;
  const BOX_Y_MIN = (height - BOX_HEIGHT) / 2;
  const BOX_Y_MAX = BOX_Y_MIN + BOX_HEIGHT;

  const [scanned, setScanned] = useState(false);
  const [dbItems, setDbItems] = useState([]);
  const [refreshing, setRefreshing] = useState(false);

  // Pro & Upgrade State

  // Advertising state
  const [adConfig, setAdConfig] = useState(null);
  const [scansUntilAd, setScansUntilAd] = useState(0);
  const [showInterstitial, setShowInterstitial] = useState(false);

  // Card payment (Surfboard) state
  const [payBusy, setPayBusy] = useState(false);

  const buildPaymentPageUrl = (plan, extra = {}) => {
    const p = ['plan=' + encodeURIComponent(plan)];
    if (session?.user?.id) p.push('user_id=' + encodeURIComponent(session.user.id));
    if (extra.amount != null) p.push('amount=' + encodeURIComponent(extra.amount));
    if (extra.email) p.push('email=' + encodeURIComponent(extra.email));
    if (extra.note) p.push('note=' + encodeURIComponent(extra.note));
    return `${PAYMENT_PAGE_BASE}?${p.join('&')}`;
  };

  // Authentication
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSignUpMode, setIsSignUpMode] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');

  // Item modal
  const [modalVisible, setModalVisible] = useState(false);
  const [currentBarcode, setCurrentBarcode] = useState('');
  const [itemName, setItemName] = useState('');
  const [itemPrice, setItemPrice] = useState('');
  const [itemQuantity, setItemQuantity] = useState('1');
  const [uploading, setUploading] = useState(false);
  const [editingItem, setEditingItem] = useState(null);

  // Search & filters
  const [search, setSearch] = useState('');
  const [minQuantity, setMinQuantity] = useState('');
  const [maxPrice, setMaxPrice] = useState('');

  // Offline mode
  const [offline, setOffline] = useState(false);

  // Sync tracking (shown on the Vault)
  const [lastSync, setLastSync] = useState(null);
  const [syncLog, setSyncLog] = useState([]);

  // FIFO ordering toggle
  const [fifoMode, setFifoMode] = useState(false);

  // Manual barcode entry (Pro)
  const [manualModal, setManualModal] = useState(false);
  const [manualBarcode, setManualBarcode] = useState('');

  // Low stock threshold
  const [lowStockThreshold, setLowStockThreshold] = useState('0');

  // Sell mode cart
  const [cart, setCart] = useState([]);
  const [cartExpanded, setCartExpanded] = useState(false);
  const [checkoutBusy, setCheckoutBusy] = useState(false);

  // PWA push notifications (web only)
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);

  // Grok chat assistant
  const [chatVisible, setChatVisible] = useState(false);
  const [settingsVisible, setSettingsVisible] = useState(false);
  const [showBotIcon, setShowBotIcon] = useState(true);
  const [chatMessages, setChatMessages] = useState([
    { role: 'assistant', content: GROK_GREETING },
  ]);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const chatListRef = useRef(null);

  // Sync scan lock (prevents a single barcode firing twice)
  const scannedRef = useRef(false);
  const scanSound = useAudioPlayer(require('./assets/beep.wav'));

  useEffect(() => {
    (async () => {
      try {
        const value = await AsyncStorage.getItem('fifo_order');
        if (value === 'true') setFifoMode(true);
        const last = await AsyncStorage.getItem(LAST_SYNC_KEY);
        if (last) setLastSync(last);
        const log = await AsyncStorage.getItem(SYNC_LOG_KEY);
        if (log) {
          const parsed = JSON.parse(log);
          if (Array.isArray(parsed)) setSyncLog(parsed);
        }
        const showBot = await AsyncStorage.getItem('show_bot_icon');
        if (showBot !== null) setShowBotIcon(showBot === 'true');
      } catch (_) {
        // Corrupt local settings must not stop the app from starting.
      }
    })();
  }, []);

  const toggleFifoMode = async (value) => {
    setFifoMode(value);
    await AsyncStorage.setItem('fifo_order', value ? 'true' : 'false');
  };

  const toggleBotIcon = async (value) => {
    setShowBotIcon(value);
    await AsyncStorage.setItem('show_bot_icon', value ? 'true' : 'false');
  };

  // ---- Anonymous telemetry (optional; silently ignored if it fails) ----
  const reportTelemetry = async (type, extra = {}) => {
    try {
      await fetch(TELEMETRY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type,
          platform: Platform.OS,
          version: Constants.expoConfig?.version || Constants.nativeAppVersion || '1.0.0',
          pro: false,
          ...extra,
        }),
      });
    } catch (e) {
      // Telemetry is best-effort; never block or alert the user.
    }
  };

  useEffect(() => {
    // Catch unhandled JS errors and silently report them (anonymous).
    if (ErrorUtils && typeof ErrorUtils.setGlobalHandler === 'function') {
      const original = ErrorUtils.getGlobalHandler();
      ErrorUtils.setGlobalHandler((error, isFatal) => {
        try {
          reportTelemetry('crash', {
            message: error && error.message ? error.message : String(error),
            stack: error && error.stack ? error.stack : '',
          });
        } catch (_) {}
        original(error, isFatal);
      });
    }
  }, []);

  useEffect(() => {
    // Send a small anonymous usage report once per day.
    (async () => {
      try {
        if (!session) return;
        const last = await AsyncStorage.getItem(USAGE_REPORT_KEY);
        const today = new Date().toDateString();
        if (last === today) return;
        await AsyncStorage.setItem(USAGE_REPORT_KEY, today);
        reportTelemetry('usage', {
          counts: {
            items: dbItems.length,
            units: totalItems,
            low_stock: lowStockCount,
          },
        });
      } catch (_) {}
    })();
  }, [session, dbItems]);

  // Load ad config + the persisted scans-until-ad counter.
  useEffect(() => {
    (async () => {
      const cfg = await getAdConfig();
      setAdConfig(cfg);
      try {
        const raw = await AsyncStorage.getItem('ad_scans_until');
        const val = raw != null ? parseInt(raw, 10) : null;
        const freq = cfg?.interstitial?.interstitialFrequency ?? 6;
        setScansUntilAd(
          val != null && !isNaN(val) && val > 0 ? val : freq
        );
      } catch (_) {
        setScansUntilAd(cfg?.interstitial?.interstitialFrequency ?? 6);
      }
    })();
  }, []);

  // ---- Local item metadata (low stock threshold), stored per barcode ----
  const loadLocalMeta = async () => {
    try {
      const raw = await AsyncStorage.getItem('item_meta');
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      // Corrupt metadata used to take the whole inventory down with it.
      await AsyncStorage.removeItem('item_meta').catch(() => {});
      return {};
    }
  };

  const saveLocalMeta = async (meta) => {
    await AsyncStorage.setItem('item_meta', JSON.stringify(meta));
  };

  const isLowStock = (item) => {
    const threshold = item.low_stock_threshold || 0;
    return threshold > 0 && (item.quantity || 0) <= threshold;
  };

  const lowStockCount = dbItems.filter(isLowStock).length;

  // ---- Sell mode cart ----
  const addToCart = (item) => {
    playUiSound('add');
    setCart((prev) => {
      const idx = prev.findIndex((l) => l.barcode === item.barcode);
      if (idx >= 0) {
        return prev.map((l, i) => (i === idx ? { ...l, qty: l.qty + 1 } : l));
      }
      return [
        ...prev,
        {
          id: item.id,
          barcode: item.barcode,
          item_name: item.item_name,
          price: item.price || 0,
          qty: 1,
        },
      ];
    });
  };

  const changeCartQty = (barcode, delta) => {
    setCart((prev) =>
      prev
        .map((l) => (l.barcode === barcode ? { ...l, qty: Math.max(0, l.qty + delta) } : l))
        .filter((l) => l.qty > 0)
    );
  };

  const setCartQty = (barcode, value) => {
    const digits = String(value).replace(/[^0-9]/g, '');
    setCart((prev) => {
      if (digits === '') {
        // Keep the line while the user is editing; treat empty as 0 for totals.
        return prev.map((l) => (l.barcode === barcode ? { ...l, qty: 0 } : l));
      }
      const qty = Math.max(0, parseInt(digits, 10) || 0);
      if (qty === 0) return prev.filter((l) => l.barcode !== barcode);
      return prev.map((l) => (l.barcode === barcode ? { ...l, qty } : l));
    });
  };

  const cartTotal = cart.reduce((sum, l) => sum + l.price * l.qty, 0);
  const cartUnits = cart.reduce((sum, l) => sum + l.qty, 0);

  const checkout = async () => {
    if (!cart.length || checkoutBusy) return;
    setCheckoutBusy(true);
    let soldUnits = 0;
    for (const line of cart) {
      const current = dbItems.find((i) => i.id === line.id);
      const newQty = Math.max(0, (current?.quantity || 0) - line.qty);
      soldUnits += line.qty;
      try {
        await supabase.from('inventory').update({ quantity: newQty }).eq('id', line.id);
      } catch (e) {
        // ignore individual failures
      }
    }
    setCheckoutBusy(false);
    setCart([]);
    setCartExpanded(false);
    scannedRef.current = false;
    fetchInventory();
    playUiSound('success');
    Alert.alert('Checkout complete', `Sold ${soldUnits} units. Total: $${cartTotal.toFixed(2)}`);
  };

  // Pay the cart by card through Surfboard's hosted payment page.
  // The order is created server-side (which is also where the prices come from)
  // and we only open the returned link. If Surfboard is not configured we fall
  // back to the manual payment link so the Sell tab keeps working.
  const startCardPayment = async () => {
    if (!cart.length || payBusy) return;
    setPayBusy(true);
    try {
      const {
        data: { session: live },
      } = await supabase.auth.getSession();
      if (!live?.user) {
        Alert.alert('Sign in required', 'Please sign in before paying.');
        return;
      }

      const res = await fetch(SURFBOARD_CHECKOUT_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${live.access_token}`,
        },
        // Only barcodes and quantities — the server prices the order.
        body: JSON.stringify({
          user_id: live.user.id,
          lines: cart.map((l) => ({ barcode: l.barcode, quantity: l.qty })),
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.paymentPageLink) {
        // Surfboard is unavailable in more ways than one: 503 when the secrets
        // are missing, 404 when the function was never deployed. Both mean
        // "not set up yet", so both should offer the manual link instead of a
        // dead-end error.
        const unavailable =
          res.status === 404 ||
          res.status === 503 ||
          data.code === 'not_configured' ||
          data.code === 'NOT_FOUND';
        if (unavailable) {
          const goLegacy = await confirmAction(
            'Card payments not set up',
            'Card payments are not available yet. Open the manual payment link instead?',
            'Open link'
          );
          if (goLegacy) {
            await Linking.openURL(
              buildPaymentPageUrl('sale', {
                amount: Math.round(cartTotal * 100),
                email: live.user.email || '',
                note: cart.map((l) => `${l.qty}x ${l.item_name}`).join(', '),
              })
            );
          }
          return;
        }
        playUiSound('error');
        Alert.alert(
          'Payment failed',
          data.error || data.message || 'Could not start the payment. Please try again.'
        );
        return;
      }

      // Surfboard appends the orderId to this URL and hands it back to the app.
      // openAuthSessionAsync (not openBrowserAsync) is what follows a
      // custom-scheme redirect and closes the browser on return.
      const result = await WebBrowser.openAuthSessionAsync(
        data.paymentPageLink,
        'scanpluse://payment',
        { enableBarCollapsing: true, showTitle: true, toolbarColor: '#0e1524' }
      );
      if (result.type !== 'success') {
      }
    } catch (e) {
      playUiSound('error');
      Alert.alert('Payment failed', e?.message || 'Network error. Please try again.');
    } finally {
      setPayBusy(false);
    }
  };

  // ---- Manual barcode entry ----
  const openManualEntry = () => {
    setManualBarcode('');
    setManualModal(true);
  };

  const submitManualBarcode = () => {
    const barcode = manualBarcode.trim();
    if (!barcode) return Alert.alert('Missing barcode', 'Enter a barcode.');
    setManualModal(false);
    setScanned(true);
    setCurrentBarcode(barcode);
    setItemName('');
    setItemPrice('');
    setItemQuantity('1');
    setLowStockThreshold('0');
    setEditingItem(null);
    setModalVisible(true);
  };

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
    });
    supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
    });
  }, []);

  // After the customer returns from the Surfboard page we only read what the
  useEffect(() => {
    Linking.getInitialURL().then((url) => {
      if (url) console.log('Initial URL:', url);
    });
    const sub = Linking.addEventListener('url', ({ url }) => {
      if (url) console.log('Deep link URL:', url);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (session) fetchInventory();
  }, [session]);

  // Push notifications: on by default. Auto-subscribe when permission is already
  // granted (no prompt needed). If permission isn't granted yet, we keep the
  // preference on and the user can grant it from the toggle (gesture required).
  useEffect(() => {
    if (!webPushSupported() || !session?.user) return;
    let cancelled = false;
    (async () => {
      try {
        const pref = await AsyncStorage.getItem('push_pref');
        const wantsPush = pref !== 'off'; // default ON
        if (!wantsPush) {
          const sub = await getPushSubscription();
          if (!cancelled) setPushEnabled(!!sub && Notification.permission === 'granted');
          return;
        }

        const permission = typeof Notification !== 'undefined' ? Notification.permission : 'denied';
        let sub = await getPushSubscription();

        if (permission === 'granted') {
          if (!sub) {
            const registration = await navigator.serviceWorker.ready;
            sub = await registration.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
            });
          }
          if (!cancelled && sub) {
            await savePushSubscription(sub);
            setPushEnabled(true);
          }
          return;
        }

        // Permission not granted yet (default/denied). Keep preference on;
        // actual subscription happens when user taps the toggle.
        if (!cancelled) setPushEnabled(false);
      } catch (_) {}
    })();
    return () => {
      cancelled = true;
    };
  }, [session?.user?.id]);

  const notifyOwnerOfRegistration = async (registeredEmail) => {
    try {
      const { data: { session: live } } = await supabase.auth.getSession();
      await fetch(`${SUPABASE_URL}/functions/v1/notify-registration`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${live?.access_token || SUPABASE_ANON_KEY}`,
        },
        body: JSON.stringify({
          email: registeredEmail,
          platform: Platform.OS,
          version: Constants?.expoConfig?.version || 'unknown',
        }),
      });
    } catch (e) {
      // Non-blocking: registration should still succeed even if notification fails.
      console.log('Registration notification failed:', e?.message || e);
    }
  };

  // ---- Reorder alerts: push to the phone (PWA) + email the owner ----
  const sendReorderEmail = async (items) => {
    try {
      const { data: { session: live } } = await supabase.auth.getSession();
      const sub = await getPushSubscription();
      const res = await fetch(`${SUPABASE_URL}/functions/v1/notify-reorder`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${live?.access_token || SUPABASE_ANON_KEY}`,
        },
        body: JSON.stringify({
          ...(sub ? { subscription: sub.toJSON() } : {}),
          items: items.map((i) => ({
            name: i.item_name || 'Unnamed item',
            barcode: i.barcode,
            quantity: i.quantity || 0,
            price: i.price || 0,
            threshold: i.low_stock_threshold || 0,
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      return !!data?.success;
    } catch (e) {
      console.log('Reorder alert failed:', e?.message || e);
      return false;
    }
  };

  const checkReorderNotifications = async (items) => {
    try {
      const raw = await AsyncStorage.getItem(REORDER_NOTIFIED_KEY);
      const notified = raw ? JSON.parse(raw) : {};

      // If an item is back in stock, allow it to alert again next time it runs out.
      Object.keys(notified).forEach((barcode) => {
        const item = items.find((i) => i.barcode === barcode);
        if (!item || (item.quantity || 0) > 0) delete notified[barcode];
      });

      const newlyOut = items.filter(
        (i) => (i.quantity || 0) <= 0 && !notified[i.barcode]
      );

      if (newlyOut.length > 0) {
        const sent = await sendReorderEmail(newlyOut);
        if (sent) {
          const at = new Date().toISOString();
          newlyOut.forEach((i) => {
            notified[i.barcode] = at;
          });
        }
      }

      await AsyncStorage.setItem(REORDER_NOTIFIED_KEY, JSON.stringify(notified));
    } catch (e) {
      console.log('Reorder check failed:', e?.message || e);
    }
  };

  // ---- PWA push notifications: register this phone with the app's server ----
  const savePushSubscription = async (sub) => {
    if (!session?.user) return false;
    const { error } = await supabase.auth.updateUser({
      data: { web_push: sub ? sub.toJSON() : null },
    });
    if (error) {
      console.log('Saving push subscription failed:', error.message);
      return false;
    }
    return true;
  };

  const getPushSubscription = async () => {
    if (!webPushSupported()) return null;
    try {
      const registration = await navigator.serviceWorker.ready;
      return await registration.pushManager.getSubscription();
    } catch (e) {
      console.log('Reading push subscription failed:', e?.message || e);
      return null;
    }
  };

  const togglePushNotifications = async (value) => {
    if (!webPushSupported()) {
      Alert.alert(
        'Not supported here',
        'Push notifications are available in the installed ScanPluse app on iOS/Android.'
      );
      return;
    }

    if (!value) {
      setPushBusy(true);
      try {
        await AsyncStorage.setItem('push_pref', 'off');
        const sub = await getPushSubscription();
        if (sub) await sub.unsubscribe();
        await savePushSubscription(null);
        setPushEnabled(false);
      } finally {
        setPushBusy(false);
      }
      return;
    }

    setPushBusy(true);
    try {
      await AsyncStorage.setItem('push_pref', 'on');

      if (!isInstalledPwa()) {
        Alert.alert(
          'Add to Home Screen first',
          'iPhone only sends notifications to apps added to the Home Screen. In Safari: tap Share > Add to Home Screen, open ScanPluse from the icon, then turn this on.'
        );
        return;
      }

      if (!session?.user) {
        Alert.alert('Sign in required', 'Sign in before turning on notifications.');
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        Alert.alert(
          'Notifications blocked',
          'Allow notifications for ScanPluse in your phone settings (Settings > Notifications > ScanPluse), then try again.'
        );
        return;
      }

      const registration = await navigator.serviceWorker.ready;
      let sub = await registration.pushManager.getSubscription();
      if (!sub) {
        sub = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
        });
      }

      const saved = await savePushSubscription(sub);
      setPushEnabled(saved);
      if (saved) Alert.alert('Notifications on', 'This phone will now get an alert when items run out.');
    } catch (e) {
      Alert.alert('Could not enable notifications', e?.message || 'Please try again.');
    } finally {
      setPushBusy(false);
    }
  };

  const handleAuthSubmit = async () => {
    if (authBusy) return;

    const cleanEmail = email.trim().toLowerCase();

    // Client-side checks first, so an obvious typo never costs a round trip.
    if (!cleanEmail || !password) {
      setAuthError('Please enter both your email and your password.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setAuthError('That email address does not look right.');
      return;
    }
    if (password.length < 6) {
      setAuthError('Your password must be at least 6 characters.');
      return;
    }

    setAuthError('');
    setAuthBusy(true);
    Keyboard.dismiss();

    try {
      if (isSignUpMode) {
        const { error } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
        });
        if (error) throw error;

        // Fire-and-forget owner notification email.
        notifyOwnerOfRegistration(cleanEmail);
        setIsSignUpMode(false);
        setPassword('');
        setAuthError('');
        Alert.alert('Account created', 'Your profile is ready. Sign in to start scanning.');
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
        if (error) throw error;
      }
    } catch (e) {
      setAuthError(describeAuthError(e));
    } finally {
      setAuthBusy(false);
    }
  };

  const fetchInventory = async () => {
    setRefreshing(true);
    // Cache per account, so signing out and back in as someone else on the
    // same phone can never show the previous shop's stock in offline mode.
    const userId = session?.user?.id || 'anon';
    const cacheKey = `inventory_cache_${userId}`;

    try {
      // Ask for this user's rows only. On the pre-migration database the
      // column does not exist, so fall back to the unscoped table.
      let query = supabase
        .from('inventory')
        .select('*')
        .order('scanned_at', { ascending: false });

      if (session?.user?.id) {
        query = query.eq('user_id', session.user.id);
      }

      let { data, error } = await query;

      if (isSchemaNotMigrated(error)) {
        ({ data, error } = await supabase
          .from('inventory')
          .select('*')
          .order('scanned_at', { ascending: false }));
      }

      if (error) throw error;
      if (data) {
        const meta = await loadLocalMeta();
        const merged = data.map((item) => {
          const m = meta[item.barcode] || {};
          return {
            ...item,
            low_stock_threshold: m.threshold != null ? m.threshold : 0,
          };
        });
        setDbItems(merged);
        await AsyncStorage.setItem(cacheKey, JSON.stringify(data));
        setOffline(false);

        // Email the owner when something just ran out of stock.
        checkReorderNotifications(merged);

        const now = new Date().toISOString();
        setLastSync(now);
        await AsyncStorage.setItem(LAST_SYNC_KEY, now);
        const entry = {
          at: now,
          items: data.length,
          units: data.reduce((sum, i) => sum + (i.quantity || 0), 0),
        };
        const updatedLog = [entry, ...syncLog].slice(0, 14);
        setSyncLog(updatedLog);
        await AsyncStorage.setItem(SYNC_LOG_KEY, JSON.stringify(updatedLog));
      }
    } catch (e) {
      setOffline(true);
      try {
        const cached =
          (await AsyncStorage.getItem(cacheKey)) ||
          (await AsyncStorage.getItem('inventory_cache'));

        if (cached) {
          const meta = await loadLocalMeta();
          const parsed = JSON.parse(cached).map((item) => {
            const m = meta[item.barcode] || {};
            return {
              ...item,
              low_stock_threshold: m.threshold != null ? m.threshold : 0,
            };
          });
          setDbItems(parsed);
        }
      } catch (_) {
        // A corrupt cache must never leave the spinner running: drop it.
        await AsyncStorage.removeItem(cacheKey).catch(() => {});
        setDbItems([]);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleBarcodeScanned = useCallback(async (scanningResult) => {
    if (scanned || scannedRef.current || modalVisible) return;
    scannedRef.current = true;

    // ---- Advertising: count scans toward the interstitial (non-Pro only) ----
    const adsEnabled = adConfig?.enabled;
    if (adsEnabled) {
      const next = scansUntilAd - 1;
      setScansUntilAd(next);
      try {
        await AsyncStorage.setItem('ad_scans_until', String(next));
      } catch (_) {}
      if (next <= 0) {
        const freq = adConfig?.interstitial?.interstitialFrequency ?? 6;
        setScansUntilAd(freq);
        try {
          await AsyncStorage.setItem('ad_scans_until', String(freq));
        } catch (_) {}
        setShowInterstitial(true);
      }
    }

    const { data, bounds } = scanningResult;

    if (bounds && bounds.origin) {
      const { x, y } = bounds.origin;
      const isInsideBox =
        x >= BOX_X_MIN &&
        x <= BOX_X_MAX &&
        y >= BOX_Y_MIN &&
        y <= BOX_Y_MAX;

      if (!isInsideBox) {
        scannedRef.current = false;
        return;
      }
    }

    if (SELL_TAB_ENABLED && activeTab === 'sell') {
      const existing = dbItems.find((i) => i.barcode === data);
      if (!existing) {
        setTimeout(() => {
          scannedRef.current = false;
          setScanned(false);
        }, 600);
        return Alert.alert('Not in inventory', `Barcode ${data} was not found in your stock.`);
      }
      scanSound.seekTo(0);
      scanSound.play();
      playUiSound('scan');
      setScanned(true);
      addToCart(existing);
      setCartExpanded(true);
      setTimeout(() => {
        scannedRef.current = false;
        setScanned(false);
      }, 400);
      return;
    }

    scanSound.seekTo(0);
    scanSound.play();
    playUiSound('scan');
    setScanned(true);
    setCurrentBarcode(data);
    setItemName('');
    setItemPrice('');
    setItemQuantity('1');
    setLowStockThreshold('0');
    setEditingItem(null);

    setModalVisible(true);
  }, [scanned, modalVisible, adConfig, scansUntilAd, activeTab, dbItems, scanSound]);

  const openEditItem = (item) => {
    setEditingItem(item);
    setCurrentBarcode(item.barcode || '');
    setItemName(item.item_name || '');
    setItemPrice(item.price ? String(item.price) : '');
    setItemQuantity(item.quantity ? String(item.quantity) : '1');
    setLowStockThreshold(item.low_stock_threshold ? String(item.low_stock_threshold) : '0');
    setModalVisible(true);
  };

  const saveItemToCloud = async () => {
    if (!itemName) return Alert.alert('Missing Name', 'Enter a product name.');
    if (!session?.user?.id) {
      return Alert.alert('Sign in required', 'Please sign in to save stock.');
    }
    setUploading(true);

    const payload = {
      user_id: session.user.id,
      barcode: currentBarcode,
      item_name: itemName,
      price: parseFloat(itemPrice) || 0.0,
      quantity: parseInt(itemQuantity) || 1,
    };

    try {
      const meta = await loadLocalMeta();
      meta[currentBarcode] = {
        ...(meta[currentBarcode] || {}),
        threshold: parseInt(lowStockThreshold) || 0,
      };
      await saveLocalMeta(meta);

      if (editingItem) {
        let { error } = await supabase
          .from('inventory')
          .update(payload)
          .eq('id', editingItem.id);

        if (isSchemaNotMigrated(error)) {
          // Pre-migration database: retry without user_id.
          const { user_id, ...legacy } = payload;
          ({ error } = await supabase
            .from('inventory')
            .update(legacy)
            .eq('id', editingItem.id));
        }
        if (error) throw error;
      } else {
        let { error } = await supabase
          .from('inventory')
          .upsert([payload], { onConflict: 'user_id,barcode' });

        if (isSchemaNotMigrated(error)) {
          // Pre-migration database: unique barcode only.
          const { user_id, ...legacy } = payload;
          ({ error } = await supabase
            .from('inventory')
            .upsert([legacy], { onConflict: 'barcode' }));
        }
        if (error) throw error;
      }

      setModalVisible(false);
      setScanned(false);
      scannedRef.current = false;
      setEditingItem(null);
      fetchInventory();
    } catch (e) {
      Alert.alert('Save failed', describeSaveError(e));
    } finally {
      setUploading(false);
    }
  };

  const deleteItem = async (itemId) => {
    const confirmed = await confirmAction(
      'Delete item',
      'Are you sure you want to delete this item? This cannot be undone.'
    );
    if (!confirmed) return;

    try {
      // `.select('id')` makes the deleted rows come back, so a delete that
      // matched nothing (e.g. blocked by RLS) is reported instead of failing
      // silently while the item stays on screen.
      const { data, error } = await supabase
        .from('inventory')
        .delete()
        .eq('id', itemId)
        .select('id');

      if (error) throw error;
      if (!data || data.length === 0) {
        throw new Error(
          'This item could not be deleted. It may belong to another account — refresh and try again.'
        );
      }

      // Drop it from the list immediately so the row disappears even if the
      // refetch is slow or offline.
      setDbItems((prev) => prev.filter((item) => item.id !== itemId));
      fetchInventory();
    } catch (e) {
      Alert.alert('Delete failed', describeSaveError(e));
    }
  };

  const quickIncrementQuantity = async (item) => {
    try {
      const { error } = await supabase
        .from('inventory')
        .update({ quantity: (item.quantity || 0) + 1 })
        .eq('id', item.id);
      if (error) throw error;
      fetchInventory();
    } catch (e) {
      Alert.alert('Update failed', e.message);
    }
  };

  const filteredItems = dbItems.filter((item) => {
    const nameMatch = item.item_name
      ? item.item_name.toLowerCase().includes(search.toLowerCase())
      : true;
    const barcodeMatch = item.barcode
      ? item.barcode.toLowerCase().includes(search.toLowerCase())
      : true;

    const quantityOk =
      minQuantity === '' ? true : (item.quantity || 0) >= parseInt(minQuantity);
    const priceOk =
      maxPrice === '' ? true : (item.price || 0) <= parseFloat(maxPrice);

    return (nameMatch || barcodeMatch) && quantityOk && priceOk;
  });

  const displayedItems = [...filteredItems].sort((a, b) => {
    const dateA = a.scanned_at ? new Date(a.scanned_at).getTime() : 0;
    const dateB = b.scanned_at ? new Date(b.scanned_at).getTime() : 0;
    return fifoMode ? dateA - dateB : dateB - dateA;
  });

  const totalItems = dbItems.reduce((sum, item) => sum + (item.quantity || 0), 0);
  const totalValue = dbItems.reduce(
    (sum, item) => sum + (item.quantity || 0) * (item.price || 0),
    0
  );
  const mostScanned =
    dbItems.length > 0
      ? dbItems.reduce((prev, curr) =>
          (curr.quantity || 0) > (prev.quantity || 0) ? curr : prev
        )
      : null;

  // Compact snapshot of the shop handed to Grok as read-only context.
  const buildInventoryContext = () => {
    if (!dbItems.length) return 'The inventory is currently empty.';
    const lines = dbItems
      .slice(0, 100)
      .map(
        (i) =>
          `- ${i.item_name || 'Unnamed'} (barcode ${i.barcode}): ${i.quantity || 0} in stock @ ${(
            i.price || 0
          ).toFixed(2)}`
      )
      .join('\n');
    return [
      `Items: ${dbItems.length}`,
      `Total units: ${totalItems}`,
      `Total value: ${totalValue.toFixed(2)}`,
      mostScanned
        ? `Top item: ${mostScanned.item_name} (${mostScanned.quantity || 0} units)`
        : null,
      'Stock:',
      lines,
    ]
      .filter(Boolean)
      .join('\n');
  };

  const sendChatMessage = async () => {
    const text = chatInput.trim();
    if (!text || chatBusy) return;

    const history = [...chatMessages, { role: 'user', content: text }];
    setChatMessages(history);
    setChatInput('');
    setChatBusy(true);

    try {
      const {
        data: { session: chatSession },
      } = await supabase.auth.getSession();

      const res = await fetch(GROK_CHAT_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${chatSession?.access_token || ''}`,
        },
        body: JSON.stringify({
          // Skip the local greeting; send only the real back-and-forth.
          messages: history.filter((m, idx) => !(idx === 0 && m.content === GROK_GREETING)),
          context: buildInventoryContext(),
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);

      setChatMessages((prev) => [...prev, { role: 'assistant', content: data.reply }]);
    } catch (e) {
      setChatMessages((prev) => [
        ...prev,
        { role: 'assistant', content: `\u26a0\ufe0f ${e.message}`, error: true },
      ]);
    } finally {
      setChatBusy(false);
    }
  };

  // ---- Advertising handlers ----
  const dismissInterstitial = () => {
    setShowInterstitial(false);
    const freq = adConfig?.interstitial?.interstitialFrequency ?? 6;
    setScansUntilAd(freq);
    try {
      AsyncStorage.setItem('ad_scans_until', String(freq));
    } catch (_) {}
  };

  const handleAdClicked = () => {
    // Hook for analytics if needed later.
  };

  if (!session) {
    return (
      <View style={styles.authContainer}>
        <StatusBar barStyle="light-content" />
        <View pointerEvents="none" style={styles.authGlowA} />
        <View pointerEvents="none" style={styles.authGlowB} />

        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.authInner}
        >
          <Animatable.View animation="fadeInUp" duration={600} style={styles.authCard}>
            <View style={styles.brandMark}>
              <Text style={styles.brandMarkText}>⚡</Text>
            </View>
            <Text style={styles.authTitle}>ScanPluse</Text>
            <Text style={styles.authSubtitle}>
              {isSignUpMode
                ? 'Create your account to start tracking stock.'
                : 'Scan barcodes. Track stock. Stay in control.'}
            </Text>

            <View style={styles.fieldGroup}>
              <Text style={styles.fieldLabel}>EMAIL</Text>
              <TextInput
                style={[styles.authInput, { outlineStyle: 'none' }]}
                placeholder="you@shop.com"
                placeholderTextColor={T.textFaint}
                value={email}
                onChangeText={(t) => {
                  setEmail(t);
                  if (authError) setAuthError('');
                }}
                autoCapitalize="none"
                keyboardType="email-address"
                autoComplete="email"
                textContentType="emailAddress"
                editable={!authBusy}
              />
            </View>

            <View style={styles.fieldGroup}>
              <Text style={styles.fieldLabel}>PASSWORD</Text>
              <View style={styles.passwordRow}>
                <TextInput
                  style={[styles.passwordInput, { outlineStyle: 'none' }]}
                  placeholder="••••••••"
                  placeholderTextColor={T.textFaint}
                  value={password}
                  onChangeText={(t) => {
                    setPassword(t);
                    if (authError) setAuthError('');
                  }}
                  secureTextEntry={!showPassword}
                  autoCapitalize="none"
                  autoComplete="password"
                  textContentType="password"
                  editable={!authBusy}
                  onSubmitEditing={handleAuthSubmit}
                  returnKeyType="go"
                />
                <TouchableOpacity
                  style={styles.passwordToggle}
                  onPress={() => setShowPassword((v) => !v)}
                  accessibilityRole="button"
                  accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                >
                  <Text style={styles.passwordToggleText}>
                    {showPassword ? 'Hide' : 'Show'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {authError ? (
              <Animatable.View
                key={authError}
                animation="shake"
                duration={450}
                style={styles.authErrorBox}
                accessibilityLiveRegion="polite"
                accessibilityRole="alert"
              >
                <Text style={styles.authErrorText}>⚠️ {authError}</Text>
              </Animatable.View>
            ) : null}

            <TouchableOpacity
              style={[styles.submitBtn, authBusy && styles.submitBtnBusy]}
              onPress={handleAuthSubmit}
              disabled={authBusy}
              activeOpacity={0.85}
              accessibilityState={{ busy: authBusy, disabled: authBusy }}
            >
              {authBusy ? (
                <View style={styles.submitBtnInner}>
                  <ActivityIndicator color="#ffffff" size="small" />
                  <Text style={[styles.btnText, { marginLeft: 10 }]}>
                    {isSignUpMode ? 'Creating account…' : 'Signing in…'}
                  </Text>
                </View>
              ) : (
                <Text style={styles.btnText}>
                  {isSignUpMode ? 'Create account' : 'Sign in'}
                </Text>
              )}
            </TouchableOpacity>

            <View style={styles.toggleRow}>
              <Text style={styles.toggleText}>
                {isSignUpMode ? 'Already have an account?' : 'New to ScanPluse?'}
              </Text>
              <TouchableOpacity
                onPress={() => {
                  setIsSignUpMode(!isSignUpMode);
                  setAuthError('');
                }}
              >
                <Text style={styles.toggleLink}>
                  {isSignUpMode ? 'Sign in' : 'Create one'}
                </Text>
              </TouchableOpacity>
            </View>
          </Animatable.View>

          <Text style={styles.authFooter}>Your inventory syncs securely across devices.</Text>
        </KeyboardAvoidingView>
      </View>
    );
  }

  return (
    <View style={styles.mainContainer}>
      <StatusBar barStyle="light-content" />

      {/* Item Modal */}
      <Modal visible={modalVisible} animationType="fade" transparent={true}>
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <Animatable.View animation="slideInUp" duration={280} style={styles.modalSheet}>
            <View style={styles.sheetGrabber} />
            <View style={styles.modalContent}>
              <Text style={styles.modalTitle}>
                {editingItem ? 'Edit item' : 'New item detected'}
              </Text>
              <Text style={styles.modalBarcode}>
                {editingItem ? 'Barcode' : 'Scanned barcode'} · {currentBarcode}
              </Text>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
                style={styles.modalScroll}
              >
                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>PRODUCT NAME</Text>
                  <TextInput
                    style={[styles.input, { outlineStyle: 'none' }]}
                    placeholder="e.g. Oat milk 1L"
                    placeholderTextColor={T.textFaint}
                    value={itemName}
                    onChangeText={setItemName}
                  />
                </View>
                <View style={styles.fieldRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.fieldLabel}>PRICE ($)</Text>
                    <TextInput
                      style={[styles.input, { outlineStyle: 'none' }]}
                      placeholder="0.00"
                      placeholderTextColor={T.textFaint}
                      value={itemPrice}
                      onChangeText={setItemPrice}
                      keyboardType="numeric"
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.fieldLabel}>QUANTITY</Text>
                    <TextInput
                      style={[styles.input, { outlineStyle: 'none' }]}
                      placeholder="1"
                      placeholderTextColor={T.textFaint}
                      value={itemQuantity}
                      onChangeText={setItemQuantity}
                      keyboardType="numeric"
                      selectTextOnFocus
                    />
                  </View>
                </View>
                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>LOW STOCK ALERT AT</Text>
                  <TextInput
                    style={[styles.input, { outlineStyle: 'none' }]}
                    placeholder="e.g. 5 (0 turns alerts off)"
                    placeholderTextColor={T.textFaint}
                    value={lowStockThreshold}
                    onChangeText={setLowStockThreshold}
                    keyboardType="numeric"
                    selectTextOnFocus
                  />
                </View>
              </ScrollView>

              {uploading ? (
                <ActivityIndicator color={T.accent} style={{ marginTop: 10 }} />
              ) : (
                <View style={styles.modalButtons}>
                  <TouchableOpacity
                    style={[styles.actionBtn, styles.modalBtn, styles.actionBtnGhost]}
                    onPress={() => {
                      setModalVisible(false);
                      setScanned(false);
                      scannedRef.current = false;
                      setEditingItem(null);
                    }}
                  >
                    <Text style={styles.actionBtnGhostText}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.actionBtn, styles.modalBtn, styles.actionBtnPrimary]}
                    onPress={saveItemToCloud}
                  >
                    <Text style={styles.btnText}>
                      {editingItem ? 'Save changes' : 'Add to stock'}
                    </Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          </Animatable.View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Manual Barcode Entry Modal */}
      <Modal visible={manualModal} animationType="fade" transparent={true}>
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <Animatable.View animation="slideInUp" duration={280} style={styles.modalSheet}>
            <View style={styles.sheetGrabber} />
            <View style={styles.modalContent}>
              <Text style={styles.modalTitle}>Manual barcode</Text>
              <Text style={styles.modalBarcode}>
                Type a barcode the camera couldn't read.
              </Text>
              <TextInput
                style={[styles.input, { outlineStyle: 'none' }]}
                placeholder="Barcode / product ID"
                placeholderTextColor={T.textFaint}
                value={manualBarcode}
                onChangeText={setManualBarcode}
                autoCapitalize="none"
                autoFocus
              />
              <View style={styles.modalButtons}>
                <TouchableOpacity
                  style={[styles.actionBtn, styles.modalBtn, styles.actionBtnGhost]}
                  onPress={() => setManualModal(false)}
                >
                  <Text style={styles.actionBtnGhostText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.actionBtn, styles.modalBtn, styles.actionBtnPrimary]}
                  onPress={submitManualBarcode}
                >
                  <Text style={styles.btnText}>Continue</Text>
                </TouchableOpacity>
              </View>
            </View>
          </Animatable.View>
        </KeyboardAvoidingView>
      </Modal>

      

      {/* Interstitial ad (shown every N scans, non-Pro users only) */}
      <AdInterstitial
        visible={showInterstitial && adConfig?.enabled}
        onDismiss={dismissInterstitial}
        onAdClicked={handleAdClicked}
      />

      {/* Settings Modal */}
      <Modal
        visible={settingsVisible}
        animationType="fade"
        transparent={true}
        onRequestClose={() => setSettingsVisible(false)}
      >
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <Animatable.View animation="slideInUp" duration={280} style={styles.modalSheet}>
            <View style={styles.sheetGrabber} />
            <View style={styles.modalContent}>
              <Text style={styles.modalTitle}>Settings</Text>
              <Text style={styles.modalBarcode}>Tune how the shop works for you.</Text>

              <ScrollView showsVerticalScrollIndicator={false} style={styles.modalScroll}>
                <View style={styles.settingsRow}>
                  <View style={styles.settingsIconWrap}>
                    <Text style={styles.settingsIcon}>🔄</Text>
                  </View>
                  <View style={styles.settingsTextWrap}>
                    <Text style={styles.analyticsTitle}>FIFO mode</Text>
                    <Text style={styles.analyticsText}>
                      Oldest items sell first (first in, first out)
                    </Text>
                  </View>
                  <Switch
                    value={fifoMode}
                    onValueChange={toggleFifoMode}
                    trackColor={{ false: '#2A2F3A', true: T.accent }}
                    thumbColor="#ffffff"
                  />
                </View>

                <View style={styles.settingsRow}>
                  <View style={styles.settingsIconWrap}>
                    <Text style={styles.settingsIcon}>🤖</Text>
                  </View>
                  <View style={styles.settingsTextWrap}>
                    <Text style={styles.analyticsTitle}>Assistant button</Text>
                    <Text style={styles.analyticsText}>
                      Show the AI assistant shortcut while scanning.
                    </Text>
                  </View>
                  <Switch
                    value={showBotIcon}
                    onValueChange={toggleBotIcon}
                    trackColor={{ false: '#2A2F3A', true: T.accent }}
                    thumbColor="#ffffff"
                  />
                </View>

                {Platform.OS === 'web' && (
                  <View style={styles.settingsRow}>
                    <View style={styles.settingsIconWrap}>
                      <Text style={styles.settingsIcon}>🔔</Text>
                    </View>
                    <View style={styles.settingsTextWrap}>
                      <Text style={styles.analyticsTitle}>Push notifications</Text>
                      <Text style={styles.analyticsText}>
                        Get an alert when items run out of stock.
                      </Text>
                      {!isInstalledPwa() && (
                        <Text style={styles.settingsHint}>
                          Add ScanPluse to your Home Screen first, then turn this on.
                        </Text>
                      )}
                    </View>
                    {pushBusy ? (
                      <ActivityIndicator color={T.accent} />
                    ) : (
                      <Switch
                        value={pushEnabled}
                        onValueChange={togglePushNotifications}
                        trackColor={{ false: '#2A2F3A', true: T.accent }}
                        thumbColor="#ffffff"
                      />
                    )}
                  </View>
                )}
              </ScrollView>

              <TouchableOpacity
                style={[styles.actionBtn, styles.actionBtnPrimary, { marginTop: 12 }]}
                onPress={() => setSettingsVisible(false)}
              >
                <Text style={styles.btnText}>Done</Text>
              </TouchableOpacity>
            </View>
          </Animatable.View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Grok chat assistant */}
      <Modal
        visible={chatVisible}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setChatVisible(false)}
      >
        <KeyboardAvoidingView
          style={styles.chatOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={styles.chatSheet}>
            <View style={styles.sheetGrabber} />
            <View style={styles.chatHeader}>
              <View style={styles.chatHeaderLeft}>
                <View style={styles.chatAvatar}>
                  <Text style={styles.chatAvatarText}>✦</Text>
                </View>
                <View>
                  <Text style={styles.chatTitle}>AI Assistant</Text>
                  <Text style={styles.chatSubtitle}>Ask about your inventory</Text>
                </View>
              </View>
              <TouchableOpacity
                style={styles.chatCloseBtn}
                onPress={() => setChatVisible(false)}
                accessibilityLabel="Close assistant"
              >
                <Text style={styles.chatClose}>✕</Text>
              </TouchableOpacity>
            </View>

            <FlatList
              ref={chatListRef}
              data={chatMessages}
              keyExtractor={(_, i) => String(i)}
              style={styles.chatList}
              contentContainerStyle={{ paddingVertical: 8 }}
              onContentSizeChange={() => chatListRef.current?.scrollToEnd({ animated: true })}
              renderItem={({ item }) => (
                <View
                  style={[
                    styles.chatBubble,
                    item.role === 'user' ? styles.chatBubbleUser : styles.chatBubbleBot,
                    item.error && styles.chatBubbleError,
                  ]}
                >
                  <Text style={styles.chatBubbleText}>{item.content}</Text>
                </View>
              )}
              ListFooterComponent={
                chatBusy ? (
                  <View style={[styles.chatBubble, styles.chatBubbleBot, styles.chatTyping]}>
                    <ActivityIndicator color="#8e8e93" />
                  </View>
                ) : null
              }
            />

            <View style={styles.chatInputRow}>
              <TextInput
                style={[styles.chatInput, { outlineStyle: 'none' }]}
                placeholder="Ask about your stock or sales…"
                placeholderTextColor={T.textFaint}
                value={chatInput}
                onChangeText={setChatInput}
                onSubmitEditing={sendChatMessage}
                returnKeyType="send"
                editable={!chatBusy}
                multiline
              />
              <TouchableOpacity
                style={[styles.chatSend, chatBusy && { opacity: 0.5 }]}
                onPress={sendChatMessage}
                disabled={chatBusy || !chatInput.trim()}
              >
                <Text style={styles.chatSendText}>Send</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <View style={{ flex: 1 }}>
        {activeTab === 'scanner' ? (
          !permission ? (
            <View style={styles.centerContainer}>
              <ActivityIndicator color={T.accent} />
            </View>
          ) : !permission.granted ? (
            <View style={styles.centerContainer}>
              <View style={styles.emptyIcon}>
                <Text style={styles.emptyIconText}>📷</Text>
              </View>
              <Text style={styles.emptyTitle}>Camera access needed</Text>
              <Text style={styles.emptyText}>
                Allow camera access so ScanPluse can read barcodes.
              </Text>
              <TouchableOpacity
                style={[styles.actionBtn, styles.actionBtnPrimary, styles.emptyBtn]}
                onPress={requestPermission}
              >
                <Text style={styles.btnText}>Enable camera</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.cameraWrapper} pointerEvents="auto">
              <CameraView
                key={activeTab}
                facing="back"
                style={styles.cameraFill}
                onBarcodeScanned={scanned ? undefined : handleBarcodeScanned}
                onCameraReady={handleCameraReady}
                onMountError={handleCameraError}
                barcodeScannerSettings={{ barcodeTypes: BARCODE_TYPES }}
              />
              <ScanOverlay
                xMin={BOX_X_MIN}
                yMin={BOX_Y_MIN}
                xMax={BOX_X_MAX}
                yMax={BOX_Y_MAX}
                accent={T.accent}
                label="Align a barcode inside the frame"
              />
              <TouchableOpacity
                style={[
                  styles.manualButton,
                  { top: BOX_Y_MIN + BOX_HEIGHT + 26 },
                ]}
                onPress={openManualEntry}
                activeOpacity={0.85}
              >
                <Text style={styles.manualButtonIcon}>⌨</Text>
                <Text style={styles.manualButtonText}>Enter barcode manually</Text>
              </TouchableOpacity>
              {cameraError ? (
                <View style={styles.cameraErrorOverlay}>
                  <Text style={styles.cameraErrorText}>⚠️ {cameraError}</Text>
                  <TouchableOpacity
                    style={[styles.actionBtn, styles.actionBtnPrimary, { paddingHorizontal: 24 }]}
                    onPress={() => {
                      setCameraError(null);
                      requestPermission();
                    }}
                  >
                    <Text style={styles.btnText}>Retry camera</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
            </View>
          )
        ) : SELL_TAB_ENABLED && activeTab === 'sell' ? (
          !permission ? (
            <View style={styles.centerContainer}>
              <ActivityIndicator color={T.success} />
            </View>
          ) : !permission.granted ? (
            <View style={styles.centerContainer}>
              <Text style={styles.emptyTitle}>Camera access needed</Text>
              <Text style={styles.emptyText}>
                Allow camera access so ScanPluse can add items to the cart.
              </Text>
              <TouchableOpacity
                style={[styles.actionBtn, styles.actionBtnPrimary, styles.emptyBtn, { backgroundColor: T.success }]}
                onPress={requestPermission}
              >
                <Text style={styles.btnText}>Enable camera</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.cameraWrapper} pointerEvents="auto">
              <CameraView
                key={activeTab}
                facing="back"
                style={styles.cameraFill}
                onBarcodeScanned={scanned ? undefined : handleBarcodeScanned}
                onCameraReady={handleCameraReady}
                onMountError={handleCameraError}
                barcodeScannerSettings={{ barcodeTypes: BARCODE_TYPES }}
              />
              <ScanOverlay
                xMin={BOX_X_MIN}
                yMin={BOX_Y_MIN}
                xMax={BOX_X_MAX}
                yMax={BOX_Y_MAX}
                accent={T.success}
                label="Scan items to add them to the cart"
              />
              <View style={styles.sellCartPanel}>
                <TouchableOpacity
                  style={styles.cartBar}
                  onPress={() => setCartExpanded(!cartExpanded)}
                >
                  <Text style={styles.cartBarText}>
                    🛒 {cartUnits} items · ${cartTotal.toFixed(2)} {cartExpanded ? '▼' : '▲'}
                  </Text>
                </TouchableOpacity>
                {cartExpanded && (
                  <>
                    <FlatList
                      data={cart}
                      keyExtractor={(l) => l.barcode.toString()}
                      style={{ maxHeight: 220 }}
                      contentContainerStyle={{ paddingHorizontal: 16 }}
                      renderItem={({ item }) => (
                        <View style={styles.cartItemRow}>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.itemNameText}>{item.item_name}</Text>
                            <Text style={styles.barcodeText}>
                              {item.qty} × ${item.price?.toFixed(2) || '0.00'} = $
                              {(item.qty * (item.price || 0)).toFixed(2)}
                            </Text>
                          </View>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                            <TouchableOpacity onPress={() => changeCartQty(item.barcode, -1)}>
                              <Text style={{ color: '#ff453a', fontWeight: '800', fontSize: 18 }}>−</Text>
                            </TouchableOpacity>
                            <TextInput
                              value={String(item.qty)}
                              onChangeText={(v) => setCartQty(item.barcode, v)}
                              keyboardType="number-pad"
                              inputMode="numeric"
                              selectTextOnFocus
                              style={styles.qtyInput}
                            />
                            <TouchableOpacity onPress={() => changeCartQty(item.barcode, 1)}>
                              <Text style={{ color: '#30d158', fontWeight: '800', fontSize: 18 }}>+</Text>
                            </TouchableOpacity>
                          </View>
                        </View>
                      )}
                      ListEmptyComponent={
                        <Text style={{ color: '#8e8e93', textAlign: 'center', padding: 16 }}>
                          Scan items to add them to the cart.
                        </Text>
                      }
                    />
                    <TouchableOpacity style={styles.checkoutBtn} onPress={checkout}>
                      {checkoutBusy ? (
                        <ActivityIndicator color="#ffffff" />
                      ) : (
                        <Text style={styles.btnText}>Checkout · ${cartTotal.toFixed(2)}</Text>
                      )}
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.payLinkBtn}
                      onPress={startCardPayment}
                      disabled={!cart.length || payBusy}
                    >
                      {payBusy ? (
                        <ActivityIndicator color="#ffffff" />
                      ) : (
                        <Text style={styles.btnText}>
                          💳 Pay {cartTotal.toFixed(2)} by card
                        </Text>
                      )}
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.manualLinkBtn}
                      onPress={() =>
                        Linking.openURL(
                          buildPaymentPageUrl('sale', {
                            amount: Math.round(cartTotal * 100),
                            email: session?.user?.email || '',
                            note: cart.map((l) => `${l.qty}x ${l.item_name}`).join(', '),
                          })
                        )
                      }
                      disabled={!cart.length}
                    >
                      <Text style={styles.manualLinkBtnText}>
                        🔗 Manual payment link
                      </Text>
                    </TouchableOpacity>
                  </>
                )}
              </View>
            </View>
          )
        ) : (
          <FlatList
            data={displayedItems}
            keyExtractor={(item) => item.id.toString()}
            refreshing={refreshing}
            onRefresh={fetchInventory}
            contentContainerStyle={styles.inventoryContainer}
            showsVerticalScrollIndicator={false}
            ListHeaderComponent={
              <>
                <View style={styles.headerRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.headerEyebrow}>INVENTORY</Text>
                    <Text style={styles.tabHeading}>Stockroom</Text>
                    <Text style={styles.headerSubtitle}>
                      {dbItems.length === 0
                        ? 'Nothing tracked yet'
                        : `${dbItems.length} product${dbItems.length === 1 ? '' : 's'} tracked`}
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={styles.iconBtn}
                    onPress={() => setSettingsVisible(true)}
                    accessibilityLabel="Open settings"
                  >
                    <Text style={styles.iconBtnText}>⚙</Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.statRow}>
                  <View style={styles.statCard}>
                    <Text style={styles.statLabel}>PRODUCTS</Text>
                    <Text style={styles.statValue}>{dbItems.length}</Text>
                  </View>
                  <View style={styles.statCard}>
                    <Text style={styles.statLabel}>UNITS</Text>
                    <Text style={styles.statValue}>{totalItems}</Text>
                  </View>
                  <View style={styles.statCard}>
                    <Text style={styles.statLabel}>VALUE</Text>
                    <Text style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit>
                      ${totalValue.toFixed(2)}
                    </Text>
                  </View>
                </View>

                {lowStockCount > 0 && (
                  <View style={styles.alertPill}>
                    <Text style={styles.alertPillDot}>●</Text>
                    <Text style={styles.alertPillText}>
                      {lowStockCount} item{lowStockCount === 1 ? '' : 's'} running low
                    </Text>
                  </View>
                )}

                <View style={styles.glassCard}>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>TOP ITEM</Text>
                    <Text style={styles.metaValue} numberOfLines={1}>
                      {mostScanned
                        ? `${mostScanned.item_name || 'Untitled'} · ${mostScanned.quantity || 0} units`
                        : '—'}
                    </Text>
                  </View>
                  <View style={styles.metaDivider} />
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>LAST SYNC</Text>
                    <Text
                      style={[styles.metaValue, offline && { color: T.warning }]}
                      numberOfLines={1}
                    >
                      {offline
                        ? 'Offline · cached data'
                        : lastSync
                          ? new Date(lastSync).toLocaleString()
                          : 'Never'}
                    </Text>
                  </View>
                  <View style={styles.metaDivider} />
                  <TouchableOpacity onPress={() => supabase.auth.signOut()}>
                    <Text style={styles.signOutText}>Sign out of this account</Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.glassCard}>
                  <View style={styles.cardHeaderRow}>
                    <Text style={styles.cardTitle}>Find an item</Text>
                    {search || minQuantity || maxPrice ? (
                      <TouchableOpacity
                        onPress={() => {
                          setSearch('');
                          setMinQuantity('');
                          setMaxPrice('');
                        }}
                      >
                        <Text style={styles.clearLink}>Clear</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>

                  <View style={styles.searchWrap}>
                    <Text style={styles.searchIcon}>⌕</Text>
                    <TextInput
                      style={[styles.searchInput, { outlineStyle: 'none' }]}
                      placeholder="Search by name or barcode"
                      placeholderTextColor={T.textFaint}
                      value={search}
                      onChangeText={setSearch}
                    />
                  </View>

                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <TextInput
                      style={[styles.input, styles.filterInput, { flex: 1, outlineStyle: 'none' }]}
                      placeholder="Min quantity"
                      placeholderTextColor={T.textFaint}
                      value={minQuantity}
                      onChangeText={setMinQuantity}
                      keyboardType="numeric"
                    />
                    <TextInput
                      style={[styles.input, styles.filterInput, { flex: 1, outlineStyle: 'none' }]}
                      placeholder="Max price"
                      placeholderTextColor={T.textFaint}
                      value={maxPrice}
                      onChangeText={setMaxPrice}
                      keyboardType="numeric"
                    />
                  </View>

                  {offline && (
                    <Text style={styles.offlineNote}>Offline mode · showing cached inventory</Text>
                  )}
                </View>

                <View style={styles.glassCard}>
                  <Text style={styles.sectionTitle}>Recent syncs</Text>
                  {syncLog.length === 0 ? (
                    <Text style={styles.analyticsText}>
                      No syncs yet. Pull down to sync your inventory.
                    </Text>
                  ) : (
                    syncLog.slice(0, 5).map((entry, i) => (
                      <View key={entry.at + i} style={styles.logRow}>
                        <View style={styles.logDot} />
                        <Text style={styles.logText}>
                          {new Date(entry.at).toLocaleDateString()}{' '}
                          {new Date(entry.at).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                          {'  ·  '}
                          {entry.items} item{entry.items === 1 ? '' : 's'} · {entry.units} units
                        </Text>
                      </View>
                    ))
                  )}
                </View>

                {/* Banner ad (non-Pro users only) */}
                {adConfig?.enabled && <AdBanner onAdClicked={handleAdClicked} />}
              </>
            }
            ListEmptyComponent={
              dbItems.length === 0 ? (
                <View style={styles.emptyCard}>
                  <View style={styles.emptyIcon}>
                    <Text style={styles.emptyIconText}>📦</Text>
                  </View>
                  <Text style={styles.emptyTitle}>Your vault is empty</Text>
                  <Text style={styles.emptyText}>Scan a barcode to add your first product.</Text>
                </View>
              ) : (
                <Text style={styles.emptyFilterText}>No items match these filters.</Text>
              )
            }
            renderItem={({ item }) => {
              const lowStock = isLowStock(item);
              const initial = (item.item_name || '?').trim().charAt(0).toUpperCase();
              return (
                <Animatable.View animation="fadeInUp" duration={350}>
                  <View style={[styles.itemRow, lowStock && styles.lowStockRow]}>
                    <View style={[styles.itemIconWrap, lowStock && styles.itemIconWrapLow]}>
                      <Text style={styles.itemIconText}>{initial}</Text>
                    </View>

                    <TouchableOpacity
                      style={styles.itemBody}
                      onPress={() => openEditItem(item)}
                      onLongPress={() => quickIncrementQuantity(item)}
                      activeOpacity={0.7}
                    >
                      <Text style={styles.itemNameText} numberOfLines={1}>
                        {item.item_name || 'Untitled item'}
                      </Text>
                      <Text style={styles.barcodeText} numberOfLines={1}>
                        #{item.barcode}
                      </Text>
                      <View style={styles.itemMetaRow}>
                        <Text style={styles.priceText}>
                          ${item.price?.toFixed(2) || '0.00'}
                        </Text>
                        <View style={[styles.qtyBadge, lowStock && styles.qtyBadgeLow]}>
                          <Text style={[styles.qtyBadgeText, lowStock && { color: T.danger }]}>
                            {item.quantity || 0} in stock
                          </Text>
                        </View>
                      </View>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={styles.deleteBtn}
                      onPress={() => deleteItem(item.id)}
                      hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                      accessibilityLabel={`Delete ${item.item_name || 'item'}`}
                    >
                      <Text style={styles.deleteBtnText}>✕</Text>
                    </TouchableOpacity>
                  </View>
                </Animatable.View>
              );
            }}
          />
        )}
      </View>

      {showBotIcon && activeTab === 'scanner' && (
        <TouchableOpacity
          style={styles.grokButton}
          onPress={() => setChatVisible(true)}
          activeOpacity={0.85}
        >
          <Text style={styles.grokButtonText}>✦</Text>
          <Text style={styles.grokButtonLabel}>AI</Text>
        </TouchableOpacity>
      )}

      <BlurView intensity={45} tint="dark" style={styles.tabBar}>
        <TouchableOpacity style={styles.tabButton} onPress={() => setActiveTab('scanner')}>
          <View style={[styles.tabPill, activeTab === 'scanner' && styles.tabPillActive]}>
            <Text style={[styles.tabButtonText, activeTab === 'scanner' && styles.activeTabText]}>
              Scan
            </Text>
          </View>
        </TouchableOpacity>
        {SELL_TAB_ENABLED && (
          <TouchableOpacity style={styles.tabButton} onPress={() => setActiveTab('sell')}>
            <View style={[styles.tabPill, activeTab === 'sell' && styles.tabPillActiveSell]}>
              <Text style={[styles.tabButtonText, activeTab === 'sell' && styles.activeTabTextSell]}>
                Sell
              </Text>
            </View>
          </TouchableOpacity>
        )}
        <TouchableOpacity style={styles.tabButton} onPress={() => setActiveTab('inventory')}>
          <View style={[styles.tabPill, activeTab === 'inventory' && styles.tabPillActive]}>
            <Text style={[styles.tabButtonText, activeTab === 'inventory' && styles.activeTabText]}>
              Vault
            </Text>
          </View>
        </TouchableOpacity>
      </BlurView>
    </View>
  );
}

const styles = StyleSheet.create({
  mainContainer: { flex: 1, backgroundColor: T.bg },

  // ---------------------------------------------------------------- Auth ----
  authContainer: {
    flex: 1,
    backgroundColor: T.bg,
    paddingHorizontal: 20,
    overflow: 'hidden',
  },
  authGlowA: {
    position: 'absolute',
    width: 340,
    height: 340,
    borderRadius: 170,
    top: -140,
    right: -120,
    backgroundColor: 'rgba(99,102,241,0.20)',
  },
  authGlowB: {
    position: 'absolute',
    width: 300,
    height: 300,
    borderRadius: 150,
    bottom: -160,
    left: -110,
    backgroundColor: 'rgba(52,211,153,0.09)',
  },
  authInner: {
    flex: 1,
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
    justifyContent: 'center',
    paddingVertical: 32,
  },
  authCard: {
    backgroundColor: 'rgba(255,255,255,0.045)',
    borderWidth: 1,
    borderColor: T.border,
    borderRadius: 26,
    padding: 24,
  },
  brandMark: {
    width: 54,
    height: 54,
    borderRadius: 17,
    backgroundColor: T.accentSoft,
    borderWidth: 1,
    borderColor: T.accentBorder,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 18,
  },
  brandMarkText: { fontSize: 24 },
  authTitle: {
    fontSize: 30,
    fontWeight: '800',
    color: T.text,
    letterSpacing: -0.6,
    marginBottom: 8,
  },
  authSubtitle: {
    fontSize: 14,
    color: T.textDim,
    lineHeight: 20,
    marginBottom: 26,
  },
  fieldGroup: { marginBottom: 14 },
  fieldLabel: {
    fontSize: 10.5,
    fontWeight: '700',
    color: T.textDim,
    letterSpacing: 1.2,
    marginBottom: 8,
  },
  authInput: {
    width: '100%',
    height: 52,
    borderColor: T.border,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 0,
    textAlignVertical: 'center',
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.04)',
    color: T.text,
    fontSize: 15,
  },
  passwordRow: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 52,
    borderColor: T.border,
    borderWidth: 1,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.04)',
    paddingRight: 4,
  },
  passwordInput: {
    flex: 1,
    height: '100%',
    paddingHorizontal: 16,
    paddingVertical: 0,
    textAlignVertical: 'center',
    color: T.text,
    fontSize: 15,
  },
  passwordToggle: {
    height: '100%',
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
  passwordToggleText: {
    color: T.accentText,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  submitBtn: {
    width: '100%',
    height: 52,
    backgroundColor: T.accent,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 10,
    shadowColor: T.accent,
    shadowOpacity: 0.35,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  submitBtnBusy: { opacity: 0.8 },
  submitBtnInner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  authErrorBox: {
    width: '100%',
    backgroundColor: T.dangerSoft,
    borderColor: 'rgba(251,113,133,0.4)',
    borderWidth: 1,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
    marginBottom: 4,
  },
  authErrorText: {
    color: '#FDA4AF',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
    lineHeight: 18,
  },
  toggleRow: {
    flexDirection: 'row',
    marginTop: 20,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  toggleText: { color: T.textDim, fontSize: 13 },
  toggleLink: { color: T.accentText, fontWeight: '800', fontSize: 13 },
  authFooter: {
    color: T.textFaint,
    fontSize: 11.5,
    textAlign: 'center',
    marginTop: 20,
    letterSpacing: 0.2,
  },

  // ------------------------------------------------------------ Scanner ----
  centerContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: T.bg, padding: 24 },
  cameraWrapper: { flex: 1, backgroundColor: '#000000' },
  cameraFill: { flex: 1 },
  cameraErrorOverlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(5,7,13,0.88)',
    padding: 24,
    gap: 14,
  },
  cameraErrorText: { color: T.text, fontSize: 14, textAlign: 'center', lineHeight: 20 },

  scanDim: { position: 'absolute', backgroundColor: 'rgba(5,7,13,0.55)' },
  scanTargetBox: { position: 'absolute', width: BOX_WIDTH, height: BOX_HEIGHT },
  scanCorner: { position: 'absolute', width: 30, height: 30, borderWidth: 0 },
  scanBeam: {
    position: 'absolute',
    left: 18,
    right: 18,
    top: '50%',
    height: 1,
    opacity: 0.3,
  },
  scanHint: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  scanHintText: {
    color: 'rgba(255,255,255,0.92)',
    fontSize: 12.5,
    fontWeight: '600',
    backgroundColor: 'rgba(5,7,13,0.62)',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 20,
    overflow: 'hidden',
  },
  manualButton: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(5,7,13,0.72)',
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: T.borderStrong,
  },
  manualButtonIcon: { color: T.text, fontSize: 14 },
  manualButtonText: { color: T.text, fontWeight: '700', fontSize: 13 },

  // ------------------------------------------------------------- Modals ----
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(3,5,10,0.72)',
    justifyContent: 'flex-end',
    paddingTop: 60,
  },
  modalSheet: {
    width: '100%',
    maxWidth: 540,
    alignSelf: 'center',
    backgroundColor: '#0B0F19',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderWidth: 1,
    borderColor: T.border,
    paddingTop: 10,
    overflow: 'hidden',
    maxHeight: '92%',
  },
  sheetGrabber: {
    width: 44,
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignSelf: 'center',
    marginBottom: 10,
  },
  modalContent: {
    paddingHorizontal: 20,
    paddingTop: 4,
    paddingBottom: 24,
    maxHeight: '100%',
  },
  modalScroll: { maxHeight: 420 },
  modalTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: T.text,
    letterSpacing: -0.3,
    marginBottom: 5,
  },
  modalBarcode: { fontSize: 12.5, color: T.textDim, marginBottom: 20 },
  modalButtons: { flexDirection: 'row', gap: 10, marginTop: 8 },
  actionBtn: {
    height: 50,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 14,
    paddingHorizontal: 18,
  },
  modalBtn: { flex: 1 },
  actionBtnGhost: {
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: T.border,
  },
  actionBtnGhostText: { color: T.text, fontWeight: '700', fontSize: 14 },
  actionBtnPrimary: {
    backgroundColor: T.accent,
    shadowColor: T.accent,
    shadowOpacity: 0.3,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  btnText: { color: '#ffffff', fontWeight: '700', fontSize: 14 },
  input: {
    width: '100%',
    height: 48,
    borderColor: T.border,
    borderWidth: 1,
    marginBottom: 14,
    paddingHorizontal: 14,
    paddingVertical: 0,
    textAlignVertical: 'center',
    borderRadius: 13,
    backgroundColor: 'rgba(255,255,255,0.04)',
    color: T.text,
    fontSize: 15,
  },
  fieldRow: { flexDirection: 'row', gap: 12 },

  // ----------------------------------------------------------- Settings ----
  settingsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 15,
    borderBottomWidth: 1,
    borderBottomColor: T.border,
  },
  settingsIconWrap: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: T.surfaceStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingsIcon: { fontSize: 16 },
  settingsTextWrap: { flex: 1 },
  settingsHint: { color: T.textFaint, fontSize: 11.5, lineHeight: 16, marginTop: 6 },
  analyticsTitle: { fontSize: 14, fontWeight: '700', color: T.text, marginBottom: 2 },
  analyticsText: { fontSize: 12.5, color: T.textDim, lineHeight: 18 },

  // ---------------------------------------------------------- Inventory ----
  inventoryContainer: {
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingTop: 18,
    paddingBottom: 14,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 18,
  },
  headerEyebrow: {
    fontSize: 10.5,
    fontWeight: '700',
    color: T.accentText,
    letterSpacing: 1.6,
    marginBottom: 6,
  },
  tabHeading: {
    fontSize: 30,
    fontWeight: '800',
    color: T.text,
    letterSpacing: -0.7,
  },
  headerSubtitle: { fontSize: 13, color: T.textDim, marginTop: 4 },
  iconBtn: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: T.surface,
    borderWidth: 1,
    borderColor: T.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  iconBtnText: { fontSize: 17, color: T.text },

  statRow: { flexDirection: 'row', gap: 10, marginBottom: 12 },
  statCard: {
    flex: 1,
    backgroundColor: T.surface,
    borderWidth: 1,
    borderColor: T.border,
    borderRadius: 18,
    paddingVertical: 14,
    paddingHorizontal: 12,
  },
  statLabel: {
    fontSize: 9.5,
    fontWeight: '700',
    color: T.textDim,
    letterSpacing: 1.2,
    marginBottom: 8,
  },
  statValue: {
    fontSize: 22,
    fontWeight: '800',
    color: T.text,
    letterSpacing: -0.5,
  },
  alertPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: T.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(251,113,133,0.3)',
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 14,
    marginBottom: 12,
  },
  alertPillDot: { color: T.danger, fontSize: 10 },
  alertPillText: { color: '#FECDD3', fontSize: 13, fontWeight: '600' },

  glassCard: {
    backgroundColor: T.surface,
    borderWidth: 1,
    borderColor: T.border,
    borderRadius: 20,
    padding: 16,
    marginBottom: 12,
  },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  metaLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: T.textDim,
    letterSpacing: 1.1,
  },
  metaValue: { flexShrink: 1, fontSize: 13, color: T.text, textAlign: 'right' },
  metaDivider: { height: 1, backgroundColor: T.border, marginVertical: 12 },
  signOutText: {
    color: T.danger,
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
    paddingVertical: 2,
  },

  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  sectionTitle: { fontSize: 15, fontWeight: '700', color: T.text, marginBottom: 12 },
  cardTitle: { fontSize: 15, fontWeight: '700', color: T.text },
  clearLink: { color: T.accentText, fontSize: 13, fontWeight: '700', marginBottom: 12 },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 48,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: T.border,
    backgroundColor: 'rgba(255,255,255,0.04)',
    paddingHorizontal: 14,
    marginBottom: 12,
  },
  searchIcon: { color: T.textDim, fontSize: 17 },
  searchInput: {
    flex: 1,
    height: '100%',
    paddingVertical: 0,
    textAlignVertical: 'center',
    color: T.text,
    fontSize: 15,
  },
  filterInput: { marginBottom: 0, height: 44, borderRadius: 12, fontSize: 14 },
  offlineNote: { color: T.warning, fontSize: 12, marginTop: 10 },

  logRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2, paddingVertical: 4 },
  logDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: T.accentText },
  logText: { flex: 1, color: T.textDim, fontSize: 12.5, lineHeight: 18 },

  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 18,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: T.border,
    backgroundColor: T.surface,
  },
  lowStockRow: {
    borderColor: 'rgba(251,113,133,0.4)',
    backgroundColor: 'rgba(251,113,133,0.06)',
  },
  itemIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: T.accentSoft,
    borderWidth: 1,
    borderColor: T.accentBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemIconWrapLow: {
    backgroundColor: T.dangerSoft,
    borderColor: 'rgba(251,113,133,0.35)',
  },
  itemIconText: { color: T.accentText, fontSize: 17, fontWeight: '800' },
  itemBody: { flex: 1 },
  itemNameText: { fontSize: 15, fontWeight: '700', color: T.text },
  barcodeText: { fontSize: 11.5, color: T.textFaint, marginTop: 3, letterSpacing: 0.3 },
  itemMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  priceText: { fontSize: 13, fontWeight: '700', color: T.text },
  qtyBadge: {
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: T.border,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  qtyBadgeLow: { backgroundColor: T.dangerSoft, borderColor: 'rgba(251,113,133,0.3)' },
  qtyBadgeText: { fontSize: 11, fontWeight: '700', color: T.textDim },
  deleteBtn: {
    width: 34,
    height: 34,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.04)',
    borderWidth: 1,
    borderColor: T.border,
  },
  deleteBtnText: { color: T.textFaint, fontSize: 13, fontWeight: '700' },

  emptyCard: {
    alignItems: 'center',
    paddingVertical: 32,
    paddingHorizontal: 24,
    backgroundColor: T.surface,
    borderWidth: 1,
    borderColor: T.border,
    borderRadius: 20,
    marginTop: 4,
  },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: 20,
    backgroundColor: T.surfaceStrong,
    borderWidth: 1,
    borderColor: T.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  emptyIconText: { fontSize: 26 },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: T.text,
    textAlign: 'center',
    marginBottom: 6,
  },
  emptyText: {
    fontSize: 13,
    color: T.textDim,
    textAlign: 'center',
    lineHeight: 19,
    marginBottom: 18,
  },
  emptyBtn: { paddingHorizontal: 24, marginBottom: 0 },
  emptyFilterText: { color: T.textDim, textAlign: 'center', padding: 24, fontSize: 13 },

  // ---------------------------------------------------------------- Sell ----
  cartBar: {
    backgroundColor: T.success,
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: 'center',
  },
  cartBarText: { color: '#04231A', fontWeight: '800', fontSize: 14 },
  sellCartPanel: {
    position: 'absolute',
    bottom: 16,
    left: 16,
    right: 16,
    borderRadius: 20,
    backgroundColor: 'rgba(8,11,18,0.92)',
    padding: 10,
    borderWidth: 1,
    borderColor: T.border,
  },
  checkoutBtn: {
    marginTop: 10,
    backgroundColor: T.success,
    height: 50,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  payLinkBtn: {
    marginTop: 8,
    backgroundColor: T.accent,
    height: 46,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  manualLinkBtn: {
    marginTop: 8,
    height: 38,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: T.border,
  },
  manualLinkBtnText: {
    color: T.textDim,
    fontSize: 12.5,
    fontWeight: '700',
  },
  cartItemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: T.border,
  },
  qtyInput: {
    color: T.text,
    fontWeight: '700',
    width: 52,
    textAlign: 'center',
    borderWidth: 1,
    borderColor: T.border,
    borderRadius: 10,
    paddingVertical: 5,
    paddingHorizontal: 6,
    backgroundColor: T.surface,
  },

  // ----------------------------------------------------------- Tab bar ----
  tabBar: {
    flexDirection: 'row',
    height: 64,
    width: '92%',
    maxWidth: 420,
    alignSelf: 'center',
    alignItems: 'center',
    marginBottom: 12,
    borderRadius: 22,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: T.border,
    backgroundColor: 'rgba(12,14,22,0.72)',
  },
  tabButton: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tabPill: {
    paddingVertical: 9,
    paddingHorizontal: 20,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  tabPillActive: {
    backgroundColor: T.accentSoft,
    borderColor: T.accentBorder,
  },
  tabPillActiveSell: {
    backgroundColor: T.successSoft,
    borderColor: 'rgba(52,211,153,0.35)',
  },
  tabButtonText: {
    fontSize: 13,
    color: T.textFaint,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  activeTabText: { color: T.accentText },
  activeTabTextSell: { color: '#6EE7B7' },

  grokButton: {
    position: 'absolute',
    right: 16,
    bottom: 90,
    height: 50,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 18,
    borderRadius: 25,
    backgroundColor: T.accent,
    shadowColor: T.accent,
    shadowOpacity: 0.4,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
    zIndex: 10,
  },
  grokButtonText: { color: '#ffffff', fontSize: 16, fontWeight: '800' },
  grokButtonLabel: { color: '#ffffff', fontSize: 13, fontWeight: '800', letterSpacing: 0.4 },

  // --------------------------------------------------------------- Chat ----
  chatOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(3,5,10,0.6)' },
  chatSheet: {
    height: '80%',
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 16,
    paddingTop: 8,
    borderWidth: 1,
    borderColor: T.border,
    backgroundColor: '#0B0F19',
    overflow: 'hidden',
  },
  chatHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  chatHeaderLeft: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  chatAvatar: {
    width: 40,
    height: 40,
    borderRadius: 14,
    backgroundColor: T.accentSoft,
    borderWidth: 1,
    borderColor: T.accentBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chatAvatarText: { color: T.accentText, fontSize: 18, fontWeight: '800' },
  chatTitle: { color: T.text, fontSize: 16, fontWeight: '800' },
  chatSubtitle: { color: T.textFaint, fontSize: 11.5, marginTop: 2 },
  chatCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: T.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chatClose: { color: T.textDim, fontSize: 14, fontWeight: '700' },
  chatList: { flex: 1 },
  chatBubble: {
    maxWidth: '85%',
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 11,
    marginBottom: 10,
  },
  chatBubbleUser: { alignSelf: 'flex-end', backgroundColor: T.accent, borderBottomRightRadius: 6 },
  chatBubbleBot: {
    alignSelf: 'flex-start',
    backgroundColor: T.surfaceStrong,
    borderWidth: 1,
    borderColor: T.border,
    borderBottomLeftRadius: 6,
  },
  chatBubbleError: { borderColor: 'rgba(251,113,133,0.5)' },
  chatBubbleText: { color: T.text, fontSize: 14, lineHeight: 20 },
  chatTyping: { paddingVertical: 12 },
  chatInputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingVertical: 12,
  },
  chatInput: {
    flex: 1,
    maxHeight: 110,
    minHeight: 46,
    borderColor: T.border,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: T.surface,
    color: T.text,
    fontSize: 14,
  },
  chatSend: {
    height: 46,
    paddingHorizontal: 18,
    borderRadius: 16,
    backgroundColor: T.accent,
    justifyContent: 'center',
    alignItems: 'center',
  },
  chatSendText: { color: '#ffffff', fontWeight: '700', fontSize: 13 },
});
