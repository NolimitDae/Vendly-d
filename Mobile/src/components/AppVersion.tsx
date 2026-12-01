import React from 'react';
import { StyleSheet, Text } from 'react-native';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { DARK, FONTS } from '../constants/colors';
import { iosBuildNumber } from '../utils/nativeBuild';

/**
 * "Version 1.2.1 (5) · updated Dec 1": which app is installed and which over-the-air update it runs,
 * so it's easy to check a device has the latest.
 */
export default function AppVersion() {
  const version = Constants.expoConfig?.version ?? '';
  const build = iosBuildNumber();
  const updated = !Updates.isEmbeddedLaunch && Updates.createdAt ? ` · updated ${Updates.createdAt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : '';
  return (
    <Text style={s.text} selectable>
      Version {version}
      {build ? ` (${build})` : ''}
      {updated}
    </Text>
  );
}

const s = StyleSheet.create({
  text: { color: DARK.muted, fontSize: 12, fontFamily: FONTS.regular, textAlign: 'center', marginTop: 24 },
});
