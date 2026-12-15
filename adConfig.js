import AsyncStorage from '@react-native-async-storage/async-storage';

const AD_CONFIG_KEY = 'ad_config';
const AD_SCANS_KEY = 'ad_scans_until';

/* ------------------------------------------------------------------ */
/* Default advertising configuration.                                 */
/* Edit these values to change what is shown, how often, and where    */
/* clicks go. You can also override them remotely (see remoteConfig). */
/* ------------------------------------------------------------------ */
const DEFAULT_CONFIG = {
  // Master switch. Set false to disable all ads.
  enabled: true,

  // When true, Pro subscribers still see ads. Keep false so Pro = no ads.
  showToPro: false,

  // Show the full-screen interstitial every N successful scans.
  interstitialFrequency: 6,

  // Bottom banner shown in the Stockroom / inventory screen.
  banner: {
    enabled: true,
    title: 'Advertise with ScanPluse',
    subtitle: 'Reach thousands of shop owners scanning barcodes every day.',
    clickUrl: 'https://example.com/advertise',
    color: '#6366F1',
  },

  // Full-screen interstitial shown periodically.
  interstitial: {
    enabled: true,
    title: 'Special Offer',
    subtitle: 'Upgrade to Pro and remove ads forever.',
    clickUrl: 'https://example.com/upgrade',
    color: '#10b981',
    ctaText: 'Go Pro →',
  },

  // Optional URL to a JSON config fetched on startup. Lets you update
  // ads (images, links, frequency) without releasing a new build.
  remoteConfigUrl: null,
};

let cachedConfig = null;

/**
 * Resolve the active ad config: defaults <- remote fetch <- local override.
 * Best-effort: network failures are silently ignored and defaults are used.
 */
export async function getAdConfig() {
  if (cachedConfig) return cachedConfig;

  let config = { ...DEFAULT_CONFIG };

  // 1) Remote config (e.g. EXPO_PUBLIC_AD_CONFIG_URL or remoteConfigUrl)
  const remoteUrl =
    process.env.EXPO_PUBLIC_AD_CONFIG_URL || config.remoteConfigUrl;
  if (remoteUrl) {
    try {
      const res = await fetch(remoteUrl, { cache: 'no-cache' });
      if (res.ok) {
        const remote = await res.json();
        config = { ...config, ...remote };
      }
    } catch (_) {
      // ignore - fall back to defaults/local
    }
  }

  // 2) Local override stored in AsyncStorage (e.g. from an admin screen)
  try {
    const raw = await AsyncStorage.getItem(AD_CONFIG_KEY);
    if (raw) {
      const local = JSON.parse(raw);
      config = { ...config, ...local };
    }
  } catch (_) {
    // ignore
  }

  cachedConfig = config;
  return config;
}

/**
 * Persist a partial ad-config override locally and bust the memory cache.
 * Useful for an admin/remote-config screen.
 */
export async function setAdConfigLocal(partial) {
  try {
    const raw = await AsyncStorage.getItem(AD_CONFIG_KEY);
    const current = raw ? JSON.parse(raw) : {};
    const updated = { ...current, ...partial };
    await AsyncStorage.setItem(AD_CONFIG_KEY, JSON.stringify(updated));
    cachedConfig = null;
  } catch (_) {
    // ignore
  }
}

/**
 * Read how many scans remain before the next interstitial is shown.
 */
export async function getScansUntilAd() {
  try {
    const raw = await AsyncStorage.getItem(AD_SCANS_KEY);
    if (raw != null) {
      const val = parseInt(raw, 10);
      if (!isNaN(val)) return val;
    }
  } catch (_) {}
  return DEFAULT_CONFIG.interstitialFrequency;
}

/**
 * Persist the scans-until-ad counter.
 */
export async function setScansUntilAd(value) {
  try {
    await AsyncStorage.setItem(AD_SCANS_KEY, String(value));
  } catch (_) {}
}

export { DEFAULT_CONFIG, AD_CONFIG_KEY, AD_SCANS_KEY };

