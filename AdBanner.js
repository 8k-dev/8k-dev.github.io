import React, { useEffect, useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Linking,
} from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { getAdConfig } from './adConfig';

/**
 * Bottom banner ad.
 *
 * Renders nothing when ads are disabled or the banner is turned off.
 * Pressing opens the banner's clickUrl in an external browser.
 *
 * Props:
 *   style        - extra View style (e.g. absolute positioning)
 *   onAdClicked  - callback fired when the banner is pressed
 */
export default function AdBanner({ style, onAdClicked }) {
  const [config, setConfig] = useState(null);

  useEffect(() => {
    getAdConfig().then(setConfig);
  }, []);

  const handlePress = async () => {
    const url = config?.banner?.clickUrl;
    if (!url) return;
    try {
      // expo-web-browser works on iOS/Android; on web it falls back to a new tab.
      await WebBrowser.openBrowserAsync(url);
    } catch (_) {
      try {
        await Linking.openURL(url);
      } catch (__) {
        // ignore
      }
    }
    if (onAdClicked) onAdClicked();
  };

  if (!config?.enabled || !config?.banner?.enabled) return null;

  const banner = config.banner;

  return (
    <TouchableOpacity
      style={[styles.banner, style]}
      onPress={handlePress}
      activeOpacity={0.85}
    >
      <View
        style={[styles.bannerAccent, { backgroundColor: banner.color || '#6366F1' }]}
      />
      <View style={styles.bannerBody}>
        <Text style={styles.bannerLabel}>SPONSORED</Text>
        <Text style={styles.bannerTitle}>
          {banner.title || 'Advertise with us'}
        </Text>
        <Text style={styles.bannerSubtitle}>
          {banner.subtitle || 'Tap to learn more'}
        </Text>
      </View>
      <Text style={styles.bannerArrow}>→</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 13,
    paddingLeft: 17,
    paddingRight: 14,
    borderRadius: 18,
    marginBottom: 12,
    backgroundColor: 'rgba(255,255,255,0.045)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.09)',
    overflow: 'hidden',
  },
  bannerAccent: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 3,
  },
  bannerBody: { flex: 1, marginRight: 8 },
  bannerLabel: {
    fontSize: 9.5,
    fontWeight: '700',
    color: '#98A2B3',
    letterSpacing: 1.4,
    marginBottom: 5,
  },
  bannerTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#F4F6FB',
    marginBottom: 3,
  },
  bannerSubtitle: {
    fontSize: 11.5,
    color: '#98A2B3',
    lineHeight: 16,
  },
  bannerArrow: {
    fontSize: 18,
    fontWeight: '700',
    color: '#98A2B3',
    marginLeft: 6,
  },
});
