import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Image, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Field, GradientButton, ScreenHeader, ui } from '../../components/brand';
import { DARK, FONTS } from '../../constants/colors';
import { api } from '../../services/api';
import { apiMessage } from '../auth/SignIn';

type Step = 'status' | 'setup' | 'codes' | 'disable' | 'newCodes';

const codeReady = (v: string) => /^\d{6}$/.test(v) || /^[a-z0-9]{10}$/.test(v.replace(/-/g, ''));

/** Two-step login: turn it on with an authenticator app, save backup codes, or turn it off. */
export default function TwoFactor({ navigation }: { navigation: NativeStackNavigationProp<any> }) {
  const insets = useSafeAreaInsets();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const [step, setStep] = useState<Step>('status');
  const [secret, setSecret] = useState('');
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [backup, setBackup] = useState(false);
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api
      .get('/auth/2fa-status')
      .then((r) => {
        setEnabled(!!r.data?.data?.enabled);
        setLeft(r.data?.data?.backup_codes_left ?? null);
      })
      .catch(() => setEnabled(false));
  }, []);
  useEffect(load, [load]);

  const go = (next: Step) => {
    setCode('');
    setBackup(false);
    setStep(next);
  };

  const run = async (fn: () => Promise<void>, failTitle: string) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      Alert.alert(failTitle, apiMessage(err, 'Something went wrong. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  const ok = (res: any) => {
    if (res.data?.success === false) throw new Error(res.data?.message);
    return res.data?.data;
  };

  const startSetup = () =>
    run(async () => {
      const d = ok(await api.post('/auth/generate-2fa-secret', {}));
      setSecret(d.secret);
      setQr(d.qrCode);
      go('setup');
    }, 'Could not start setup');

  const openAuthenticator = () =>
    Linking.openURL(`otpauth://totp/Vendly?secret=${secret}&issuer=Vendly`).catch(() =>
      Alert.alert('No authenticator app found', 'Install one (like Google Authenticator or Authy), or add the key below by hand.'),
    );

  const turnOn = () =>
    run(async () => {
      const d = ok(await api.post('/auth/enable-2fa', { token: code }));
      setEnabled(true);
      setCodes(d?.backup_codes ?? []);
      setLeft(d?.backup_codes?.length ?? null);
      go(d?.backup_codes?.length ? 'codes' : 'status');
    }, 'That code didn’t work');

  const turnOff = () =>
    run(async () => {
      ok(await api.post('/auth/disable-2fa', { token: code }));
      setEnabled(false);
      setLeft(null);
      go('status');
      Alert.alert('Two-step login is off');
    }, 'That code didn’t work');

  const makeNewCodes = () =>
    run(async () => {
      const d = ok(await api.post('/auth/2fa-backup-codes', { token: code }));
      setCodes(d.backup_codes);
      setLeft(d.backup_codes.length);
      go('codes');
    }, 'That code didn’t work');

  const shareCodes = () => Share.share({ message: `Vendly backup codes (each works once)\n\n${codes.join('\n')}` }).catch(() => {});

  const codeField = (allowBackup: boolean) => (
    <>
      {backup ? (
        <Field key="backup" label="Backup code" placeholder="xxxxx-xxxxx" value={code} onChangeText={(t) => setCode(t.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 11))} autoCapitalize="none" autoCorrect={false} spellCheck={false} maxLength={11} autoFocus />
      ) : (
        <Field key="app" label="Code from your authenticator app" placeholder="000000" value={code} onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={6} autoFocus />
      )}
      {allowBackup && (
        <Pressable onPress={() => { setBackup(!backup); setCode(''); }} accessibilityRole="button" hitSlop={8} style={{ alignSelf: 'flex-start' }}>
          <Text style={ui.link}>{backup ? 'Use the code from my authenticator app' : 'Lost your phone? Use a backup code'}</Text>
        </Pressable>
      )}
    </>
  );

  let body: React.ReactNode;
  if (enabled === null) {
    body = <ActivityIndicator color={DARK.accent} style={{ marginTop: 40 }} />;
  } else if (step === 'setup') {
    body = (
      <>
        <Text style={s.lead}>Set up your authenticator app</Text>
        <Text style={ui.muted}>1. Add Vendly to an authenticator app like Google Authenticator or Authy.</Text>
        <GradientButton title="Open my authenticator app" onPress={openAuthenticator} />
        <View style={s.card}>
          <Text style={ui.muted}>Or enter this key in the app:</Text>
          <Text selectable style={s.key}>{secret}</Text>
          {!!qr && (
            <>
              <Text style={ui.muted}>Or scan this from another device:</Text>
              <Image source={{ uri: qr }} style={s.qr} accessibilityLabel="QR code for your authenticator app" />
            </>
          )}
        </View>
        <Text style={ui.muted}>2. Enter the 6-digit code the app shows for Vendly.</Text>
        {codeField(false)}
        <GradientButton title="Turn on" onPress={turnOn} disabled={code.length !== 6} loading={busy} />
        <Pressable onPress={() => go('status')} accessibilityRole="button" hitSlop={8} style={{ alignSelf: 'center' }}>
          <Text style={ui.link}>Cancel</Text>
        </Pressable>
      </>
    );
  } else if (step === 'codes') {
    body = (
      <>
        <Text style={s.lead}>Save your backup codes</Text>
        <Text style={ui.muted}>If you lose your phone, sign in with one of these instead of the app’s code. Each works once. This is the only time they’re shown, so keep them somewhere safe.</Text>
        <View style={[s.card, s.codes]}>
          {codes.map((c) => (
            <Text key={c} selectable style={s.code}>{c}</Text>
          ))}
        </View>
        <GradientButton title="Save or share them" onPress={shareCodes} />
        <Pressable onPress={() => { setCodes([]); go('status'); }} accessibilityRole="button" hitSlop={8} style={{ alignSelf: 'center' }}>
          <Text style={ui.link}>I’ve saved them</Text>
        </Pressable>
      </>
    );
  } else if (step === 'disable' || step === 'newCodes') {
    const off = step === 'disable';
    body = (
      <>
        <Text style={s.lead}>{off ? 'Turn off two-step login' : 'Make new backup codes'}</Text>
        <Text style={ui.muted}>{off ? 'Enter the code from your authenticator app, or a backup code.' : 'Enter the code from your authenticator app. Your old backup codes will stop working.'}</Text>
        {codeField(off)}
        <GradientButton title={off ? 'Turn off' : 'Make new codes'} onPress={off ? turnOff : makeNewCodes} disabled={off ? !codeReady(code) : code.length !== 6} loading={busy} />
        <Pressable onPress={() => go('status')} accessibilityRole="button" hitSlop={8} style={{ alignSelf: 'center' }}>
          <Text style={ui.link}>Cancel</Text>
        </Pressable>
      </>
    );
  } else if (enabled) {
    body = (
      <>
        <View style={s.statusRow}>
          <Ionicons name="shield-checkmark" size={22} color={DARK.accent} />
          <Text style={s.lead}>Two-step login is on</Text>
        </View>
        <Text style={ui.muted}>When you sign in, we’ll ask for a code from your authenticator app.</Text>
        <Text style={ui.muted}>{left === null ? '' : left === 0 ? 'No backup codes left. Make new ones.' : `${left} backup code${left === 1 ? '' : 's'} left.`}</Text>
        <GradientButton title="Make new backup codes" onPress={() => go('newCodes')} />
        <Pressable onPress={() => go('disable')} accessibilityRole="button" hitSlop={8} style={{ alignSelf: 'center' }}>
          <Text style={s.danger}>Turn off two-step login</Text>
        </Pressable>
      </>
    );
  } else {
    body = (
      <>
        <Text style={s.lead}>Protect your account</Text>
        <Text style={ui.muted}>Two-step login asks for a code from an authenticator app when you sign in, so a stolen password alone isn’t enough.</Text>
        <GradientButton title="Turn on two-step login" onPress={startSetup} loading={busy} />
      </>
    );
  }

  return (
    <KeyboardAvoidingView style={s.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom + 24, gap: 24 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        <ScreenHeader title="Two-step login" onBack={() => navigation.goBack()} />
        <View style={{ paddingHorizontal: 20, gap: 16 }}>{body}</View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: DARK.bg },
  lead: { color: '#fff', fontSize: 20, lineHeight: 30, fontFamily: FONTS.medium },
  card: { backgroundColor: DARK.card, borderRadius: 16, padding: 16, gap: 10 },
  key: { color: '#fff', fontSize: 15, fontFamily: FONTS.semibold, letterSpacing: 1 },
  qr: { width: 160, height: 160, alignSelf: 'center', borderRadius: 8, backgroundColor: '#fff' },
  codes: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  code: { width: '48%', color: '#fff', fontSize: 16, fontFamily: FONTS.semibold, textAlign: 'center', paddingVertical: 6, letterSpacing: 1 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  danger: { color: '#fca5a5', fontSize: 14, fontFamily: FONTS.semibold },
});
