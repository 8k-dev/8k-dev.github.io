import React, { useEffect, useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Modal,
} from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { getAdConfig } from './adConfig';

/**
 * Full-screen interstitial ad modal.
 *
 * Props:
 *   visible        - whether the modal is shown
 *   onDismiss      - called when the user skips/closes the ad
 *   onAdClicked    - called when the user taps the CTA
 */
export default function AdInterstitial({ visible, onDismiss, onAdClicked }) {
  const [config, setConfig] = useState(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (visible) {
      getAdConfig().then((cfg) => {
        setConfig(cfg);
        setLoaded(true);
      });
    } else {
      setLoaded(false);
    }
  }, [visible]);

  const handlePress = async () => {
    const url = config?.interstitial?.clickUrl;
    if (!url) return;
    try {
      await WebBrowser.openBrowserAsync(url);
    } catch (_) {
      // ignore
    }
    if (onAdClicked) onAdClicked();
  };

  if (!visible) return null;
  if (!loaded) return null;
  if (!config?.enabled || !config?.interstitial?.enabled) {
    onDismiss();
    return null;
  }

  const it = config.interstitial;

  return (
    <Modal visible animationType="fade" transparent onRequestClose={onDismiss}>
      <View style={styles.overlay}>
        {/* Tapping the background dismisses without opening the link. */}
        <TouchableOpacity style={styles.backdrop} onPress={onDismiss} />

        <View style={styles.card}>
          <View style={[styles.accent, { backgroundColor: it.color || '#10b981' }]} />
          <TouchableOpacity style={styles.close} onPress={onDismiss} accessibilityLabel="Close ad">
            <Text style={styles.closeText}>✕</Text>
          </TouchableOpacity>

          <Text style={styles.label}>SPONSORED</Text>
          <Text style={styles.title}>{it.title || 'Special Offer'}</Text>
          <Text style={styles.subtitle}>
            {it.subtitle || 'Tap to learn more'}
          </Text>

          <TouchableOpacity
            style={[styles.cta, { backgroundColor: it.color || '#10b981' }]}
            onPress={handlePress}
          >
            <Text style={styles.ctaText}>
              {it.ctaText || 'Learn more →'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.skip} onPress={onDismiss}>
            <Text style={styles.skipText}>Skip</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(3,5,10,0.8)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
  },
  backdrop: { ...StyleSheet.absoluteFillObject },
  card: {
    width: '100%',
    maxWidth: 350,
    padding: 24,
    paddingTop: 28,
    borderRadius: 24,
    alignItems: 'center',
    backgroundColor: '#0B0F19',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.09)',
    overflow: 'hidden',
  },
  accent: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 3,
  },
  close: {
    position: 'absolute',
    top: 14,
    right: 14,
    width: 34,
    height: 34,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.06)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  closeText: {
    color: '#98A2B3',
    fontWeight: '700',
    fontSize: 15,
    textAlign: 'center',
  },
  label: {
    fontSize: 9.5,
    fontWeight: '700',
    color: '#98A2B3',
    letterSpacing: 1.4,
    marginBottom: 10,
  },
  title: {
    fontSize: 22,
    fontWeight: '800',
    color: '#F4F6FB',
    letterSpacing: -0.3,
    marginBottom: 8,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 14,
    color: '#98A2B3',
    textAlign: 'center',
    marginBottom: 22,
    lineHeight: 20,
  },
  cta: {
    width: '100%',
    height: 50,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 12,
  },
  ctaText: {
    color: '#ffffff',
    fontWeight: '800',
    fontSize: 15,
  },
  skip: { marginBottom: 2, padding: 6 },
  skipText: {
    color: '#6B7280',
    fontWeight: '700',
    fontSize: 13,
  },
});
