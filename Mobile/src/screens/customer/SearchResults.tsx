import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Animated, FlatList, Image, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { GradientButton, ScreenHeader } from '../../components/brand';
import SearchFilters, { activeFilters, type Filters } from '../../components/SearchFilters';
import { ResultRowSkeleton } from '../../components/Skeleton';
import TestBadge from '../../components/TestBadge';
import PhotoFade from '../../components/PhotoFade';
import SearchSuggestions from '../../components/SearchSuggestions';
import { DARK, FONTS, GLASS, GLASS_EDGE } from '../../constants/colors';
import { useSaved } from '../../hooks/useSaved';
import { MarketplaceService, vendorName, type Category, type Listing, type VendorHit } from '../../services/marketplace.service';
import type { CustomerHomeStackParams } from '../../navigation/types';
import { useSlideUp } from '../../components/useSlideUp';
import SlidingTabs from '../../components/SlidingTabs';

export default function SearchResults({ navigation, route }: NativeStackScreenProps<CustomerHomeStackParams, 'SearchResults'>) {
  const { categoryId, categoryName, location, eventId } = route.params;
  const insets = useSafeAreaInsets();
  const [q, setQ] = useState(route.params.q ?? '');
  const [query, setQuery] = useState(route.params.q ?? '');
  const [suggesting, setSuggesting] = useState(false);
  const [subs, setSubs] = useState<Category['sub_categories']>([]);
  const [sub, setSub] = useState('');
  const [listings, setListings] = useState<Listing[]>([]);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState<Filters>(route.params.filters ?? {});
  const [sheet, setSheet] = useState(false);
  const slide = useSlideUp(sheet);
  const saved = useSaved();
  const nFilters = activeFilters(filters);

  useEffect(() => {
    if (!categoryId) return;
    MarketplaceService.getCategories()
      .then((r) => setSubs(r.data?.data?.find((c) => c.id === categoryId)?.sub_categories ?? []))
      .catch(() => {});
  }, [categoryId]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await MarketplaceService.search({
        q: query || undefined,
        category_id: categoryId,
        sub_category_id: sub || undefined,
        location,
        ...filters,
        limit: 30,
      });
      setListings(res.data?.data ?? []);
    } catch {
      setListings([]);
    } finally {
      setLoading(false);
    }
  }, [query, categoryId, sub, location, filters]);

  useEffect(() => {
    load();
  }, [load]);

  // vendors whose name matches what was typed, shown above the services
  const [vendors, setVendors] = useState<VendorHit[]>([]);
  useEffect(() => {
    if (!query) return setVendors([]);
    let live = true;
    MarketplaceService.searchVendors(query)
      .then((r) => live && setVendors(r.data?.data ?? []))
      .catch(() => live && setVendors([]));
    return () => {
      live = false;
    };
  }, [query]);

  return (
    <View style={s.root}>
      <FlatList showsVerticalScrollIndicator={false}
        data={listings}
        keyExtractor={(l) => l.id}
        contentContainerStyle={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom + 24, gap: 16 }}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
        ListHeaderComponent={
          <View style={{ gap: 20 }}>
            <ScreenHeader title={categoryName ?? (query ? 'Results' : 'All Services')} onBack={() => navigation.goBack()} />
            <View style={s.search}>
              <Ionicons name="search-outline" size={20} color={DARK.muted} />
              <TextInput
                style={s.searchInput}
                placeholder="Search services, vendors & places"
                placeholderTextColor={DARK.muted}
                value={q}
                onChangeText={(t) => {
                  setQ(t);
                  setSuggesting(true);
                }}
                onSubmitEditing={() => {
                  setSuggesting(false);
                  setQuery(q.trim());
                }}
                returnKeyType="search"
              />
              <Pressable onPress={() => setSheet(true)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Filters${nFilters ? `, ${nFilters} on` : ''}`}>
                <Ionicons name="options-outline" size={22} color="#fff" />
                {nFilters > 0 && <View style={s.filterDot}><Text style={s.filterDotText}>{nFilters}</Text></View>}
              </Pressable>
            </View>
            <SearchSuggestions
              text={q}
              visible={suggesting}
              style={{ marginTop: -12 }}
              onSearch={(text) => {
                setSuggesting(false);
                setQuery(text);
              }}
              onCategory={(c) => {
                setSuggesting(false);
                navigation.push('SearchResults', { categoryId: c.id, categoryName: c.name, location, eventId, filters });
              }}
              onService={(id) => {
                setSuggesting(false);
                navigation.navigate('ListingDetail', { listingId: id, eventId });
              }}
              onVendor={(id) => {
                setSuggesting(false);
                navigation.navigate('VendorProfile', { vendorId: id });
              }}
            />
            {subs && subs.length > 0 && (
              <SlidingTabs
                scroll
                items={[{ key: 'all', label: 'All' }, ...subs.map((c) => ({ key: c.id, label: c.name }))]}
                value={sub || 'all'}
                onChange={(k) => setSub(k === 'all' ? '' : k)}
                style={{ marginHorizontal: 20 }}
                accessibilityLabel="Kind of service"
              />
            )}
            {vendors.length > 0 && (
              <View style={{ gap: 12 }}>
                <Text style={s.sectionTitle}>Vendors</Text>
                <FlatList
                  horizontal
                  data={vendors}
                  keyExtractor={(v) => v.id}
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 12, paddingHorizontal: 20 }}
                  renderItem={({ item }) => <VendorCard vendor={item} onPress={() => navigation.navigate('VendorProfile', { vendorId: item.id })} />}
                />
                {(loading || listings.length > 0) && <Text style={s.sectionTitle}>Services</Text>}
              </View>
            )}
          </View>
        }
        ListEmptyComponent={
          loading ? (
            <View style={{ gap: 16 }}>
              <ResultRowSkeleton />
              <ResultRowSkeleton />
              <ResultRowSkeleton />
            </View>
          ) : (
            <View style={s.empty}>
              <Ionicons name="search-outline" size={40} color={DARK.muted} />
              <Text style={s.emptyText}>{nFilters ? 'Nothing matches these filters' : vendors.length ? 'No services match, but the vendors above do' : 'No services match yet'}</Text>
              {nFilters > 0 && (
                <Pressable onPress={() => setFilters({ sort: filters.sort })} accessibilityRole="button"><Text style={s.clear}>Clear filters</Text></Pressable>
              )}
            </View>
          )
        }
        renderItem={({ item }) => (
          <ResultCard
            item={item}
            saved={saved.has(item.id)}
            onSave={() => saved.toggle(item.id)}
            onPress={() => navigation.navigate('ListingDetail', { listingId: item.id, eventId })}
          />
        )}
      />
      <Modal visible={sheet} transparent animationType="fade" onRequestClose={() => setSheet(false)}>
        <View style={s.overlay}>
          <Animated.View style={[s.sheet, { paddingBottom: insets.bottom + 20 }, slide]}>
            <View style={s.sheetHead}>
              <Text style={s.sheetTitle}>Filters</Text>
              <Pressable onPress={() => setFilters({})} hitSlop={8} accessibilityRole="button"><Text style={s.clear}>Reset</Text></Pressable>
            </View>
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 12 }}>
              <SearchFilters value={filters} onChange={setFilters} />
            </ScrollView>
            <GradientButton title="Show results" onPress={() => setSheet(false)} />
          </Animated.View>
        </View>
      </Modal>
    </View>
  );
}

function VendorCard({ vendor, onPress }: { vendor: VendorHit; onPress: () => void }) {
  const name = vendor.business_name || vendor.name || 'Vendor';
  const photo = vendor.logo_url || vendor.avatar_url;
  return (
    <Pressable style={s.vendor} onPress={onPress} accessibilityRole="button" accessibilityLabel={`${name}, vendor`}>
      <View style={s.vendorPhoto}>
        {photo ? <Image source={{ uri: photo }} style={StyleSheet.absoluteFill} /> : <Text style={s.vendorInitial}>{name.charAt(0).toUpperCase()}</Text>}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={s.vendorName} numberOfLines={1}>{name}</Text>
        <Text style={s.vendorMeta} numberOfLines={1}>
          {vendor.avg_rating != null ? `★ ${Number(vendor.avg_rating).toFixed(1)} · ` : ''}
          {vendor.listing_count} {vendor.listing_count === 1 ? 'service' : 'services'}
        </Text>
        {!!vendor.location && <Text style={s.vendorMeta} numberOfLines={1}>{vendor.location}</Text>}
      </View>
    </Pressable>
  );
}

export function ResultCard({ item, saved, onSave, onPress }: { item: Listing; saved: boolean; onSave: () => void; onPress: () => void }) {
  return (
    <Pressable style={s.card} onPress={onPress} accessibilityRole="button" accessibilityLabel={item.title}>
      <View style={s.photo}>
        {item.images?.[0] ? (
          <Image source={{ uri: item.images[0] }} style={StyleSheet.absoluteFill} resizeMode="cover" />
        ) : (
          <Ionicons name="image-outline" size={40} color={DARK.muted} />
        )}
        <PhotoFade />
        <View style={s.price}>
          <Text style={s.priceText}>
            ${Number(item.price).toLocaleString()}
            {item.price_unit && item.price_unit !== 'fixed' ? ` / ${item.price_unit}` : ''}
          </Text>
        </View>
        <Pressable
          onPress={onSave}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={saved ? 'Remove from saved' : 'Save'}
          style={s.heart}
        >
          <Ionicons name={saved ? 'heart' : 'heart-outline'} size={18} color={saved ? '#E0479E' : '#111'} />
        </Pressable>
        {item.is_test && <TestBadge style={s.testBadge} />}
      </View>
      <View style={s.body}>
      <Text style={s.title} numberOfLines={1}>{item.title}</Text>
      <View style={s.row}>
        <View style={s.meta}>
          <Ionicons name="storefront-outline" size={16} color="#fff" />
          <Text style={s.metaText} numberOfLines={1}>{vendorName(item.vendor)}</Text>
        </View>
        {!!item.location && (
          <View style={[s.meta, { flexShrink: 1 }]}>
            <Ionicons name="location-outline" size={16} color="#fff" />
            <Text style={s.metaText} numberOfLines={1}>{item.location}{item.distance_miles != null ? ` · ${item.distance_miles} mi` : ''}</Text>
          </View>
        )}
      </View>
      <View style={s.row}>
        <View style={s.meta}>
          <Ionicons name="pricetag-outline" size={16} color="#fff" />
          <Text style={s.metaText}>{item.category?.name ?? 'Service'}</Text>
        </View>
        {item.avg_rating != null && (
          <View style={s.meta}>
            <Ionicons name="star" size={16} color="#F5B700" />
            <Text style={s.metaText}>{Number(item.avg_rating).toFixed(1)}</Text>
          </View>
        )}
      </View>
      </View>
    </Pressable>
  );
}

const s = StyleSheet.create({
  testBadge: { position: 'absolute', bottom: 10, left: 10 },
  sectionTitle: { color: '#fff', fontSize: 18, fontFamily: FONTS.semibold, marginHorizontal: 20 },
  vendor: { width: 250, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 22, ...GLASS },
  vendorPhoto: { width: 52, height: 52, borderRadius: 26, overflow: 'hidden', backgroundColor: DARK.field, alignItems: 'center', justifyContent: 'center' },
  vendorInitial: { color: '#fff', fontSize: 20, fontFamily: FONTS.semibold },
  vendorName: { color: '#fff', fontSize: 15, fontFamily: FONTS.semibold },
  vendorMeta: { color: DARK.muted, fontSize: 12, fontFamily: FONTS.regular },
  filterDot: { position: 'absolute', top: -6, right: -8, minWidth: 16, height: 16, borderRadius: 8, backgroundColor: DARK.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3 },
  filterDotText: { color: DARK.bg, fontSize: 10, fontFamily: FONTS.bold },
  clear: { color: DARK.accent, fontSize: 14, fontFamily: FONTS.semibold },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '88%', backgroundColor: DARK.bg, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 20, gap: 16 },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sheetTitle: { color: '#fff', fontSize: 20, fontFamily: FONTS.semibold },
  root: { flex: 1, backgroundColor: DARK.bg },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 20,
    paddingHorizontal: 14,
    height: 50,
    borderRadius: 99,
    backgroundColor: DARK.field,
    borderWidth: 1,
    borderColor: DARK.border,
  },
  searchInput: { flex: 1, color: '#fff', fontSize: 16, fontFamily: FONTS.regular, paddingVertical: 0 },
  empty: { alignItems: 'center', paddingVertical: 48, gap: 10 },
  emptyText: { color: DARK.muted, fontSize: 14, fontFamily: FONTS.medium },
  // photo edge to edge at the top, fading into the card; no frame around it
  card: { marginHorizontal: 20, borderRadius: 22, backgroundColor: DARK.card, ...GLASS_EDGE, overflow: 'hidden' },
  photo: { height: 210, backgroundColor: DARK.field, alignItems: 'center', justifyContent: 'center' },
  body: { paddingHorizontal: 16, paddingBottom: 16, gap: 8 },
  price: { position: 'absolute', top: 10, left: 10, backgroundColor: 'rgba(255,255,255,0.94)', borderRadius: 99, paddingHorizontal: 10, paddingVertical: 5 },
  priceText: { color: '#111', fontSize: 12, fontFamily: FONTS.semibold },
  heart: { position: 'absolute', top: 8, right: 8, width: 30, height: 30, borderRadius: 15, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  title: { color: '#fff', fontSize: 18, lineHeight: 24, fontFamily: FONTS.semibold },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  metaText: { color: '#fff', fontSize: 14, fontFamily: FONTS.regular, flexShrink: 1 },
});
