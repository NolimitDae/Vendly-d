import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Card, Chip, Field, GradientButton, ScreenHeader, ui } from '../../components/brand';
import LoadFailed from '../../components/LoadFailed';
import { DARK, FONTS } from '../../constants/colors';
import { EventRequestsService, eventDay, usd, type VendorEventRequest } from '../../services/eventRequests.service';
import { openInTab } from '../../navigation/crossTab';
import { apiMessage } from '../auth/SignIn';

/** Customers' event requests that fit the vendor's live packages. Answering one is free. */
export default function QuoteRequests({ navigation }: { navigation: NativeStackNavigationProp<any> }) {
  const insets = useSafeAreaInsets();
  const [rows, setRows] = useState<VendorEventRequest[] | null>(null);
  const [hasListings, setHasListings] = useState(true);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await EventRequestsService.forVendor();
      setRows(r.data?.data ?? []);
      setHasListings(r.data?.has_listings !== false);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  return (
    <KeyboardAvoidingView style={s.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom + 32, gap: 20 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        refreshControl={<RefreshControl tintColor="#fff" refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
      >
        <ScreenHeader title="Quote requests" onBack={() => navigation.goBack()} />
        <View style={{ paddingHorizontal: 20, gap: 16 }}>
          <Text style={ui.muted}>Customers near you looking for what you offer. Seeing and answering requests is free: no lead fees, ever.</Text>
          {failed && !rows ? (
            <LoadFailed what="the requests near you" onRetry={load} />
          ) : rows === null ? (
            <ActivityIndicator color="#fff" />
          ) : !hasListings ? (
            <Card><Text style={ui.muted}>Publish a package to see requests for it.</Text></Card>
          ) : rows.length === 0 ? (
            <Card><Text style={ui.muted}>No requests in your area right now. We’ll send you a notification when one comes in.</Text></Card>
          ) : (
            rows.map((r) => (
              <Card key={r.id}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                  <Text style={s.title}>{r.category ?? 'Service'} · {eventDay(r.event_date)}</Text>
                  <Text style={ui.muted}>{r.responses} {r.responses === 1 ? 'quote' : 'quotes'}</Text>
                </View>
                <Text style={ui.muted}>
                  {r.customer_first_name} · {r.location}
                  {r.budget != null ? ` · budget ${usd(r.budget)}` : ''}
                  {r.guests != null ? ` · ${r.guests} guests` : ''}
                </Text>
                <Text style={s.body}>{r.details}</Text>
                {r.responded ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="checkmark-circle" size={16} color="#6EE7B7" />
                    <Text style={[ui.muted, { color: '#A7F3D0' }]}>You sent a quote. Find it in your messages.</Text>
                  </View>
                ) : open === r.id ? (
                  <RespondForm
                    request={r}
                    onCancel={() => setOpen(null)}
                    onSent={(conversationId) => {
                      setOpen(null);
                      load();
                      openInTab(navigation, 'MessagesTab', 'ChatDetail', { conversationId, participantName: r.customer_first_name });
                    }}
                  />
                ) : (
                  <Pressable onPress={() => setOpen(r.id)} accessibilityRole="button" style={s.sendBtn}>
                    <Text style={ui.link}>Send a quote</Text>
                  </Pressable>
                )}
              </Card>
            ))
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function RespondForm({ request, onCancel, onSent }: { request: VendorEventRequest; onCancel: () => void; onSent: (conversationId: string) => void }) {
  const first = request.listings[0];
  const [listingId, setListingId] = useState(first?.id ?? '');
  const [amount, setAmount] = useState(first ? String(first.price) : '');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setBusy(true);
    try {
      const res = await EventRequestsService.respond(request.id, { listing_id: listingId, amount: Number(amount), message: message.trim() });
      const conv = res.data?.data?.conversation_id;
      if (conv) onSent(conv);
    } catch (err) {
      Alert.alert('Could not send the quote', apiMessage(err, 'Try again in a moment.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: 14, marginTop: 8 }}>
      <View style={{ gap: 8 }}>
        <Text style={ui.label}>Package</Text>
        <View style={s.chips}>
          {request.listings.map((l) => (
            <Chip key={l.id} label={l.title} active={listingId === l.id} onPress={() => { setListingId(l.id); setAmount(String(l.price)); }} />
          ))}
        </View>
      </View>
      <Field label="Your price ($)" value={amount} onChangeText={(t) => setAmount(t.replace(/[^\d.]/g, ''))} keyboardType="decimal-pad" />
      <View style={{ gap: 8 }}>
        <Text style={ui.label}>Note for {request.customer_first_name}</Text>
        <View style={[ui.field, { height: undefined, paddingVertical: 12, alignItems: 'flex-start' }]}>
          <TextInput style={[ui.input, { minHeight: 80, textAlignVertical: 'top' }]} placeholder="What’s included, and why you’re a good fit" placeholderTextColor={DARK.muted} value={message} onChangeText={setMessage} multiline maxLength={2000} />
        </View>
      </View>
      <Text style={ui.muted}>The quote goes to your chat with the customer and stays open for 14 days.</Text>
      <GradientButton title="Send quote" onPress={send} loading={busy} disabled={!listingId || !(Number(amount) >= 1) || message.trim().length < 10} />
      <Pressable onPress={onCancel} accessibilityRole="button" style={{ alignSelf: 'center' }} hitSlop={8}>
        <Text style={ui.muted}>Cancel</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: DARK.bg },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  title: { color: '#fff', fontSize: 15, fontFamily: FONTS.semibold, flex: 1 },
  body: { color: '#E9DDEB', fontSize: 14, lineHeight: 20, fontFamily: FONTS.regular },
  sendBtn: { alignSelf: 'flex-start', paddingVertical: 6 },
});
