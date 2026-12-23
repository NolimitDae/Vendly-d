import React from 'react';
import { Text, View } from 'react-native';
import { GradientButton, ui } from './brand';

/** Shown when something couldn't be loaded, so it isn't mistaken for "nothing here". */
export default function LoadFailed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <View accessibilityRole="alert" style={{ alignItems: 'center', gap: 16, paddingVertical: 32, paddingHorizontal: 20 }}>
      <Text style={[ui.muted, { textAlign: 'center' }]}>We couldn’t load {what}. Check your connection and try again.</Text>
      <GradientButton title="Try again" onPress={onRetry} />
    </View>
  );
}
