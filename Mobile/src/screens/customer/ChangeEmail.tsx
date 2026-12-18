import React, { useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Field, GradientButton, ScreenHeader, ui } from '../../components/brand';
import { DARK, FONTS } from '../../constants/colors';
import { api } from '../../services/api';
import { apiMessage } from '../auth/SignIn';

const looksLikeEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

/** Change the sign-in email: current password, then a code sent to the new address. */
export default function ChangeEmail({ navigation }: { navigation: NativeStackNavigationProp<any> }) {
  const insets = useSafeAreaInsets();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  const sendCode = async () => {
    setBusy(true);
    try {
      const res = await api.post('/auth/request-email-change', { email: email.trim(), current_password: password });
      if (res.data?.success === false) throw new Error(res.data?.message);
      setSent(true);
    } catch (err) {
      Alert.alert('Could not send the code', apiMessage(err, 'Check your password and the new email, then try again.'));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    setBusy(true);
    try {
      const res = await api.post('/auth/change-email', { email: email.trim(), token: code, current_password: password });
      if (res.data?.success === false) throw new Error(res.data?.message);
      Alert.alert('Email changed', 'Use your new email next time you sign in. You’ve been signed out on your other devices.', [{ text: 'OK', onPress: () => navigation.goBack() }]);
    } catch (err) {
      Alert.alert('Could not change your email', apiMessage(err, 'That code didn’t work. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={s.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom + 24, gap: 24 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        <ScreenHeader title="Change Email" onBack={() => navigation.goBack()} />
        <View style={{ paddingHorizontal: 20, gap: 20 }}>
          {!sent ? (
            <>
              <Text style={s.lead}>The email you sign in with</Text>
              <Field label="New Email" placeholder="you@example.com" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress" />
              <Field label="Current Password" placeholder="Enter your current password" value={password} onChangeText={setPassword} secure autoComplete="current-password" textContentType="password" />
              <Text style={ui.muted}>We’ll send a code to the new address to make sure it’s yours. Signed up with Google or Apple? Set a password first with “Forgot password”.</Text>
              <GradientButton title="Send code" onPress={sendCode} disabled={!looksLikeEmail(email) || !password} loading={busy} style={{ marginTop: 12 }} />
            </>
          ) : (
            <>
              <Text style={s.lead}>Check your new inbox</Text>
              <Text style={ui.muted}>Enter the 6-digit code we sent to {email.trim()}.</Text>
              <Field label="Code" placeholder="000000" value={code} onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={6} autoFocus />
              <GradientButton title="Change email" onPress={confirm} disabled={code.length !== 6} loading={busy} style={{ marginTop: 12 }} />
              <Pressable onPress={sendCode} disabled={busy} accessibilityRole="button" hitSlop={8} style={{ alignSelf: 'center' }}>
                <Text style={ui.link}>Send a new code</Text>
              </Pressable>
            </>
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: DARK.bg },
  lead: { color: '#fff', fontSize: 20, lineHeight: 30, fontFamily: FONTS.medium },
});
