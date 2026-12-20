import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { FONTS } from '../constants/colors';
import type { VendorTrust } from '../services/marketplace.service';

/** "ID verified" and "Usually replies within an hour". Nothing when there's nothing to show. */
export default function TrustBadges({ trust, style }: { trust?: VendorTrust | null; style?: StyleProp<ViewStyle> }) {
  if (!trust || (!trust.id_verified && !trust.reply_time_label)) return null;
  return (
    <View style={[s.row, style]}>
      {trust.id_verified && (
        <View style={[s.badge, s.verified]} accessibilityLabel="ID verified by Vendly">
          <Ionicons name="shield-checkmark" size={12} color="#A7F3D0" />
          <Text style={[s.text, { color: '#D1FAE5' }]}>ID verified</Text>
        </View>
      )}
      {!!trust.reply_time_label && (
        <View style={[s.badge, s.reply]}>
          <Ionicons name="time-outline" size={12} color="#BAE6FD" />
          <Text style={[s.text, { color: '#E0F2FE' }]}>Usually replies {trust.reply_time_label}</Text>
        </View>
      )}
    </View>
  );
}

/** How Vendly protects a customer's payment: a vendor cancelling refunds everything; a no-show is reported and reviewed. */
export function BookingProtection({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[s.protect, style]}>
      <Ionicons name="shield-checkmark-outline" size={18} color="#6EE7B7" />
      <Text style={s.protectText}>
        <Text style={{ fontFamily: FONTS.bold, color: '#fff' }}>Booking protection. </Text>
        You pay through Vendly, not straight to the vendor. If the vendor cancels, you get everything back. If they don’t show up, report a problem and Vendly steps in.
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  verified: { backgroundColor: 'rgba(16,185,129,0.22)' },
  reply: { backgroundColor: 'rgba(14,165,233,0.22)' },
  text: { fontSize: 11, fontFamily: FONTS.semibold },
  protect: { flexDirection: 'row', gap: 10, borderRadius: 14, padding: 12, backgroundColor: 'rgba(16,185,129,0.12)' },
  protectText: { flex: 1, color: '#D8CCDA', fontSize: 12, lineHeight: 17, fontFamily: FONTS.regular },
});
