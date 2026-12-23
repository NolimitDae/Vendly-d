import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { addDays, format, startOfDay } from 'date-fns';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Card, Chip, Field, GradientButton, ScreenHeader, ui } from '../../components/brand';
import MonthCalendar from '../../components/MonthCalendar';
import LoadFailed from '../../components/LoadFailed';
import { DARK, FONTS } from '../../constants/colors';
import { MarketplaceService, type Category } from '../../services/marketplace.service';
import { EventRequestsService, eventDay, usd, type MyEventRequest } from '../../services/eventRequests.service';
import { openInTab } from '../../navigation/crossTab';
import { apiMessage } from '../auth/SignIn';

/** Customers describe their event once; vendors who serve it send free quotes into chat. */
export default function EventRequests({ navigation }: { navigation: NativeStackNavigationProp<any> }) {
  const insets = useSafeAreaInsets();
  const [categories, setCategories] = useState<Category[]>([]);
  const [requests, setRequests] = useState<MyEventRequest[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [date, setDate] = useState<Date | null>(null);
  const [location, setLocation] = useState('');
  const [budget, setBudget] = useState('');
  const [guests, setGuests] = useState('');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    EventRequestsService.mine()
      .then((r) => {
        setRequests(r.data?.data ?? []);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    MarketplaceService.getCategories()
      .then((r) => setCategories(r.data?.data ?? []))
      .catch(() => setCategories([]));
    load();
  }, [load]);

  const tomorrow = startOfDay(addDays(new Date(), 1));
  const ready = !!categoryId && !!date && location.trim().length >= 2 && details.trim().length >= 10;

  const submit = async () => {
    if (!ready || !date) return;
    setBusy(true);
    try {
      await EventRequestsService.create({
        category_id: categoryId,
        location: location.trim(),
        event_date: format(date, 'yyyy-MM-dd'),
        details: details.trim(),
        ...(budget ? { budget: Number(budget) } : {}),
        ...(guests ? { guests: Number(guests) } : {}),
      });
      Alert.alert('Request sent', 'Vendors near you will send quotes to your messages.');
      setCategoryId('');
      setDate(null);
      setLocation('');
      setBudget('');
      setGuests('');
      setDetails('');
      load();
    } catch (err) {
      Alert.alert('Could not send your request', apiMessage(err, 'Try again in a moment.'));
    } finally {
      setBusy(false);
    }
  };

  const close = (id: string) =>
    Alert.alert('Close this request?', 'Vendors stop seeing it. Quotes you already got stay in your messages.', [
      { text: 'Keep open', style: 'cancel' },
      { text: 'Close', style: 'destructive', onPress: () => EventRequestsService.close(id).then(load).catch(() => Alert.alert('Could not close the request')) },
    ]);

  return (
    <KeyboardAvoidingView style={s.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom + 32, gap: 24 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        <ScreenHeader title="Get quotes" onBack={() => navigation.goBack()} />
        <View style={{ paddingHorizontal: 20, gap: 20 }}>
          <Text style={ui.muted}>Tell us about your event once. Vendors who serve your area send you a price in your messages, and you pick the one you like. It’s free.</Text>

          <View style={{ gap: 8 }}>
            <Text style={ui.label}>What do you need?</Text>
            <View style={s.chips}>
              {categories.map((c) => (
                <Chip key={c.id} label={c.name} active={categoryId === c.id} onPress={() => setCategoryId(c.id)} />
              ))}
            </View>
          </View>
          <View style={{ gap: 12 }}>
            <Text style={ui.label}>Event date{date ? ` · ${format(date, 'EEE, dd MMM yyyy')}` : ''}</Text>
            <MonthCalendar value={date} onChange={setDate} isDisabled={(d) => d < tomorrow} />
          </View>
          <Field label="Where is it?" placeholder="City, or the venue’s address" value={location} onChangeText={setLocation} maxLength={255} />
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <Field label="Budget (optional)" placeholder="$" value={budget} onChangeText={(t) => setBudget(t.replace(/[^\d.]/g, ''))} keyboardType="decimal-pad" />
            </View>
            <View style={{ flex: 1 }}>
              <Field label="Guests (optional)" placeholder="0" value={guests} onChangeText={(t) => setGuests(t.replace(/\D/g, ''))} keyboardType="number-pad" />
            </View>
          </View>
          <View style={{ gap: 8 }}>
            <Text style={ui.label}>Tell vendors about your event</Text>
            <View style={[ui.field, { height: undefined, paddingVertical: 12, alignItems: 'flex-start' }]}>
              <TextInput style={[ui.input, { minHeight: 100, textAlignVertical: 'top' }]} placeholder="What kind of event, the times, the style you like" placeholderTextColor={DARK.muted} value={details} onChangeText={setDetails} multiline maxLength={2000} />
            </View>
          </View>
          <Text style={ui.muted}>Vendors see your first name, the area and these details. Your contact details stay private.</Text>
          <GradientButton title="Ask for quotes" onPress={submit} disabled={!ready} loading={busy} />

          <Text style={s.h2}>Your requests</Text>
          {failed && !requests ? (
            <LoadFailed what="your requests" onRetry={load} />
          ) : requests === null ? (
            <ActivityIndicator color="#fff" />
          ) : requests.length === 0 ? (
            <Text style={ui.muted}>No requests yet.</Text>
          ) : (
            requests.map((r) => (
              <Card key={r.id}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                  <Text style={s.title}>
                    {r.category ?? 'Service'} · {eventDay(r.event_date)}
                  </Text>
                  {r.status === 'OPEN' ? (
                    <Pressable onPress={() => close(r.id)} hitSlop={8} accessibilityRole="button">
                      <Text style={ui.link}>Close</Text>
                    </Pressable>
                  ) : (
                    <Text style={ui.muted}>Closed</Text>
                  )}
                </View>
                <Text style={ui.muted}>
                  {r.location}
                  {r.budget != null ? ` · budget ${usd(r.budget)}` : ''}
                  {r.guests != null ? ` · ${r.guests} guests` : ''}
                </Text>
                {r.responses.length === 0 ? (
                  <Text style={ui.muted}>{r.status === 'OPEN' ? 'Waiting for quotes. We told vendors in your area.' : 'No quotes.'}</Text>
                ) : (
                  r.responses.map((x) => (
                    <Pressable
                      key={x.id}
                      style={s.quote}
                      accessibilityRole="button"
                      onPress={() => openInTab(navigation, 'MessagesTab', 'ChatDetail', { conversationId: x.conversation_id, participantName: x.vendor.name })}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={s.vendor}>{x.vendor.name}</Text>
                        {x.quote && (
                          <Text style={ui.muted}>
                            {usd(x.quote.amount)}
                            {x.quote.status !== 'PENDING' ? ` · ${x.quote.status.toLowerCase()}` : ''}
                          </Text>
                        )}
                      </View>
                      <Ionicons name="chatbubble-ellipses-outline" size={18} color={DARK.accent} />
                    </Pressable>
                  ))
                )}
              </Card>
            ))
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: DARK.bg },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  h2: { color: '#fff', fontSize: 18, fontFamily: FONTS.semibold, marginTop: 8 },
  title: { color: '#fff', fontSize: 15, fontFamily: FONTS.semibold, flex: 1 },
  vendor: { color: '#fff', fontSize: 14, fontFamily: FONTS.medium },
  quote: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: DARK.field },
});
