import React, { useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { DARK, FONTS } from '../constants/colors';
import { MarketplaceService, type Suggestions } from '../services/marketplace.service';

/** Suggestions for what's typed in a search box (at least 2 letters), fetched once typing pauses. */
export function useSearchSuggestions(text: string, enabled = true): Suggestions | null {
  const [found, setFound] = useState<Suggestions | null>(null);
  useEffect(() => {
    const q = text.trim();
    if (!enabled || q.length < 2) return setFound(null);
    let live = true;
    const t = setTimeout(() => {
      MarketplaceService.suggest(q)
        .then((r) => live && setFound(r.data?.data ?? null))
        .catch(() => live && setFound(null));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [text, enabled]);
  return found;
}

/**
 * The list under a search box: "Search for …", then matching kinds of service, packages and vendors.
 * Shown while the box is in use and something matches.
 */
export default function SearchSuggestions({
  text,
  visible,
  onSearch,
  onCategory,
  onService,
  onVendor,
  style,
}: {
  text: string;
  visible: boolean;
  onSearch: (q: string) => void;
  onCategory: (c: { id: string; name: string }) => void;
  onService: (id: string) => void;
  onVendor: (id: string) => void;
  style?: object;
}) {
  const found = useSearchSuggestions(text, visible);
  const q = text.trim();
  if (!visible || !found || q.length < 2) return null;
  const empty = !found.categories.length && !found.services.length && !found.vendors.length;
  if (empty) return null;

  return (
    <View style={[s.box, style]} accessibilityRole="menu" accessibilityLabel="Search suggestions">
      <Row icon="search-outline" title={`Search for “${q}”`} onPress={() => onSearch(q)} />
      {found.categories.map((c) => (
        <Row key={`c${c.id}`} icon="pricetag-outline" title={c.name} sub="Kind of service" onPress={() => onCategory(c)} />
      ))}
      {found.services.map((l) => (
        <Row key={`l${l.id}`} photo={l.image} icon="image-outline" title={l.title} sub={l.category ?? 'Service'} onPress={() => onService(l.id)} />
      ))}
      {found.vendors.map((v) => (
        <Row
          key={`v${v.id}`}
          photo={v.logo_url || v.avatar_url}
          round
          icon="storefront-outline"
          title={v.business_name || v.name || 'Vendor'}
          sub={`Vendor${v.avg_rating != null ? ` · ★ ${Number(v.avg_rating).toFixed(1)}` : ''}`}
          onPress={() => onVendor(v.id)}
        />
      ))}
    </View>
  );
}

function Row({ icon, title, sub, photo, round, onPress }: { icon: keyof typeof Ionicons.glyphMap; title: string; sub?: string; photo?: string | null; round?: boolean; onPress: () => void }) {
  return (
    <Pressable style={({ pressed }) => [s.row, pressed && { backgroundColor: DARK.field }]} onPress={onPress} accessibilityRole="menuitem" accessibilityLabel={sub ? `${title}, ${sub}` : title}>
      <View style={[s.thumb, round && { borderRadius: 18 }]}>
        {photo ? <Image source={{ uri: photo }} style={StyleSheet.absoluteFill} /> : <Ionicons name={icon} size={18} color={DARK.muted} />}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={s.title} numberOfLines={1}>{title}</Text>
        {!!sub && <Text style={s.sub} numberOfLines={1}>{sub}</Text>}
      </View>
    </Pressable>
  );
}

const s = StyleSheet.create({
  box: { marginHorizontal: 20, marginTop: 8, paddingVertical: 6, borderRadius: 20, backgroundColor: DARK.card, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 9 },
  thumb: { width: 36, height: 36, borderRadius: 10, overflow: 'hidden', backgroundColor: DARK.field, alignItems: 'center', justifyContent: 'center' },
  title: { color: '#fff', fontSize: 15, fontFamily: FONTS.medium },
  sub: { color: DARK.muted, fontSize: 12, fontFamily: FONTS.regular },
});
