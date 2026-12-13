// Goods received: a register of supplier deliveries with LR numbers and bill photos.
// It is evidence of arrival only; it never changes stock, the cashbook or supplier dues.
import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError } from '../api';
import { useAuth } from '../auth';
import { useAction, useResource } from '../hooks';
import { localeTag, t, useLocale } from '../i18n';
import { Routes } from '../types';
import { useUnsavedChanges } from '../pwa';
import { dateInZone } from '../financial/calendar';
import {
  Button,
  colors,
  EmptyState,
  ErrorText,
  Field,
  Heading,
  IconButton,
  Loading,
  Page,
  styles,
} from '../components/ui';
import { FilterChips, SearchField } from '../components/ListControls';
import { moneyTones } from '../components/moneyTone';
import { CompactButton, CounterField, InfoRow, kit, Notice } from '../radiosoft/kit';

type Condition = 'GOOD' | 'SHORT' | 'DAMAGED';
type Person = { user_id: string; name: string; role: string };
type Receipt = {
  id: string;
  received_on: string;
  supplier: string;
  transporter: string;
  lr_number: string;
  parcels: number | null;
  supplier_bill_no: string;
  bill_amount_paise: number | null;
  condition: Condition;
  note: string;
  photo_ids: string[];
  revision: number;
  created_at: string;
  created_by: Person;
  updated_at: string | null;
  updated_by: Person | null;
  can_edit: boolean;
  can_delete: boolean;
  history?: {
    at: string;
    by: Person;
    changes: Record<string, { from: unknown; to: unknown }>;
  }[];
};
type ReceiptList = {
  receipts: Receipt[];
  has_more: boolean;
  counts: { ALL: number; ISSUE: number };
  summary: { deliveries: number; parcels: number; bill_amount_paise: number };
};
type Navigation = NativeStackNavigationProp<Routes>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PHOTOS = 4;
const requestId = (kind: string) =>
  `${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

function shiftDate(day: string, offset: number) {
  const date = new Date(day + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
function dayLabel(day: string, today?: string) {
  if (today && day === today) return t('Today');
  if (today && day === shiftDate(today, -1)) return t('Yesterday');
  return new Date(day + 'T12:00:00Z').toLocaleDateString(localeTag(), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
function rupees(paise: number) {
  return `₹${(paise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
function parseRupees(value: string) {
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
function stamp(value: string, timeZone: string) {
  return new Date(value).toLocaleString(localeTag(), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  });
}
function roleLabel(role: string) {
  return role === 'OWNER' ? t('Owner') : t('Manager');
}
function conditionInfo(condition: Condition) {
  return {
    GOOD: {
      label: t('Received OK'),
      icon: 'checkmark-circle' as const,
      badge: kit.paidBadge,
      ink: colors.green,
    },
    SHORT: {
      label: t('Short'),
      icon: 'remove-circle' as const,
      badge: kit.dueBadge,
      ink: moneyTones.pending.ink,
    },
    DAMAGED: {
      label: t('Damaged'),
      icon: 'warning' as const,
      badge: kit.reviewBadge,
      ink: colors.red,
    },
  }[condition];
}
function useGoodsBase() {
  const { selected } = useAuth();
  return `/shops/${selected!.shop_id}/goods`;
}

/** Home-screen entry for owners and permitted managers, shown only when the owner enabled the feature. */
export function GoodsHomeCard() {
  useLocale();
  const navigation = useNavigation<Navigation>();
  const { selected } = useAuth();
  const enabled = !!selected!.permissions.record_goods;
  const overview = useResource<{ today_count: number; today_parcels: number; issues_7d: number }>(
    `/shops/${selected!.shop_id}/goods/overview`,
    60000,
    enabled,
  );
  if (!enabled) return null;
  const data = overview.data;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('Goods received')}
      onPress={() => navigation.navigate('GoodsReceived')}
      style={({ pressed }) => [local.homeCard, { opacity: pressed ? 0.75 : 1 }]}
    >
      <View style={local.homeIcon}>
        <Ionicons name="cube-outline" size={24} color={moneyTones.transfer.ink} />
      </View>
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={styles.heading}>{t('Goods received')}</Text>
        <Text style={styles.small}>
          {!data
            ? t('Supplier deliveries, LR numbers and bill photos')
            : data.today_count
              ? data.today_count === 1
                ? t('Today: 1 delivery')
                : t('Today: {0} deliveries', [data.today_count])
              : t('No deliveries recorded today')}
        </Text>
        {!!data?.issues_7d && (
          <Text style={[styles.small, { color: colors.red }]}>
            {data.issues_7d === 1
              ? t('1 delivery with a problem this week')
              : t('{0} deliveries with problems this week', [data.issues_7d])}
          </Text>
        )}
      </View>
      <Ionicons name="chevron-forward" size={20} color={colors.green} />
    </Pressable>
  );
}

export function GoodsReceivedScreen() {
  useLocale();
  const navigation = useNavigation<Navigation>();
  const { selected } = useAuth();
  const base = useGoodsBase();
  const today = dateInZone(selected!.shop.timezone);
  const [range, setRange] = useState<'today' | 'week' | 'month' | 'all'>('week');
  const [condition, setCondition] = useState<'ALL' | 'ISSUE'>('ALL');
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [gridWidth, setGridWidth] = useState(0);
  useEffect(() => {
    if (draft.trim() === query) return;
    const timer = setTimeout(() => {
      setQuery(draft.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [draft, query]);
  // A search looks across all dates: people search for an LR number without knowing when it came.
  const start = query
    ? ''
    : range === 'today'
      ? today
      : range === 'week'
        ? shiftDate(today, -6)
        : range === 'month'
          ? today.slice(0, 8) + '01'
          : '';
  const list = useResource<ReceiptList>(
    `${base}?q=${encodeURIComponent(query)}&condition=${condition}&page=${page}${start ? `&start=${start}&end=${today}` : ''}`,
    30000,
  );
  const columns = gridWidth >= 1120 ? 3 : gridWidth >= 720 ? 2 : 1;
  const data = list.data;
  return (
    <Page wide refresh={list.refresh}>
      <View style={styles.row}>
        <View style={{ flex: 1, minWidth: 220 }}>
          <Heading
            title={t('Goods received')}
            subtitle={t(
              'Supplier deliveries with LR numbers and bill photos. This register does not change stock, the cashbook or supplier dues.',
            )}
          />
        </View>
      </View>
      <Button
        title={t('Record delivery')}
        onPress={() => navigation.navigate('GoodsEntry', undefined)}
      />
      <SearchField
        label={t('Search deliveries')}
        placeholder={t('Supplier, transporter, LR or bill number')}
        value={draft}
        onChange={setDraft}
      />
      {query ? (
        <Text style={styles.small}>{t('Searching all dates.')}</Text>
      ) : (
        <View style={kit.wrap}>
          {(
            [
              ['today', t('Today')],
              ['week', t('Last 7 days')],
              ['month', t('This month')],
              ['all', t('All dates')],
            ] as const
          ).map(([key, label]) => (
            <CompactButton
              key={key}
              title={label}
              selected={range === key}
              onPress={() => {
                setRange(key);
                setPage(1);
              }}
            />
          ))}
        </View>
      )}
      <FilterChips
        label={t('Delivery condition')}
        value={condition}
        onChange={(value) => {
          setCondition(value);
          setPage(1);
        }}
        options={[
          { value: 'ALL', label: t('All deliveries'), count: data?.counts.ALL },
          { value: 'ISSUE', label: t('With problems'), count: data?.counts.ISSUE, tone: 'out' },
        ]}
      />
      {data && data.summary.deliveries > 0 && (
        <View style={kit.totals}>
          {(
            [
              [t('Deliveries'), String(data.summary.deliveries), colors.ink],
              [t('Parcels'), String(data.summary.parcels), colors.ink],
              ...(data.summary.bill_amount_paise
                ? [[t('Bill value'), rupees(data.summary.bill_amount_paise), colors.ink]]
                : []),
            ] as [string, string, string][]
          ).map(([title, value, color]) => (
            <View key={title} style={[kit.totalCell, gridWidth >= 720 && { flexBasis: '20%' }]}>
              <Text style={styles.small}>{title}</Text>
              <Text style={[kit.totalAmount, { color }]}>{value}</Text>
            </View>
          ))}
        </View>
      )}
      <ErrorText message={list.error} />
      {list.loading && <Loading />}
      {data && data.receipts.length === 0 && (
        <EmptyState
          title={
            query || condition === 'ISSUE' ? t('No matching deliveries') : t('No deliveries yet')
          }
          description={
            query || condition === 'ISSUE'
              ? t('Try another search, date range or filter.')
              : t(
                  'Record each delivery when it arrives: supplier, LR number, parcels and a photo of the bill.',
                )
          }
        />
      )}
      <View style={kit.billGrid} onLayout={(event) => setGridWidth(event.nativeEvent.layout.width)}>
        {data?.receipts.map((receipt) => (
          <View
            key={receipt.id}
            testID={`goods-card-${receipt.id}`}
            style={{
              width: gridWidth ? (gridWidth - 12 * (columns - 1)) / columns : '100%',
              minWidth: 0,
            }}
          >
            <GoodsCard
              receipt={receipt}
              today={today}
              open={() => navigation.navigate('GoodsDetail', { id: receipt.id })}
            />
          </View>
        ))}
      </View>
      <View style={kit.wrap}>
        {page > 1 && (
          <CompactButton title={t('Newer deliveries')} onPress={() => setPage(page - 1)} />
        )}
        {data?.has_more && (
          <CompactButton title={t('Older deliveries')} onPress={() => setPage(page + 1)} />
        )}
      </View>
    </Page>
  );
}

function Meta({
  icon,
  text,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  text: string;
}) {
  return (
    <View style={local.meta}>
      <Ionicons name={icon} size={15} color={colors.muted} />
      <Text style={[styles.small, { flexShrink: 1 }]}>{text}</Text>
    </View>
  );
}

function GoodsCard({
  receipt,
  today,
  open,
}: {
  receipt: Receipt;
  today: string;
  open: () => void;
}) {
  const info = conditionInfo(receipt.condition);
  const transport = [
    receipt.transporter,
    receipt.lr_number ? t('LR {0}', [receipt.lr_number]) : '',
  ].filter(Boolean);
  const bill = [
    receipt.supplier_bill_no ? t('Bill {0}', [receipt.supplier_bill_no]) : '',
    receipt.bill_amount_paise ? rupees(receipt.bill_amount_paise) : '',
  ].filter(Boolean);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('Open delivery from {0}', [receipt.supplier])}
      onPress={open}
      style={({ pressed }) => [styles.card, kit.billCard, { opacity: pressed ? 0.8 : 1 }]}
    >
      <View style={styles.row}>
        <Text style={[styles.heading, { flex: 1 }]} numberOfLines={2}>
          {receipt.supplier}
        </Text>
        <Text style={[kit.badge, info.badge]}>{info.label}</Text>
      </View>
      <Text style={styles.small}>
        {dayLabel(receipt.received_on, today)} · {t('Recorded by {0}', [receipt.created_by.name])}
      </Text>
      <View style={{ gap: 4, paddingTop: 4 }}>
        {transport.length > 0 && <Meta icon="bus-outline" text={transport.join(' · ')} />}
        {receipt.parcels !== null && (
          <Meta
            icon="cube-outline"
            text={receipt.parcels === 1 ? t('1 parcel') : t('{0} parcels', [receipt.parcels])}
          />
        )}
        {bill.length > 0 && <Meta icon="document-text-outline" text={bill.join(' · ')} />}
        {receipt.photo_ids.length > 0 && (
          <Meta
            icon="image-outline"
            text={
              receipt.photo_ids.length === 1
                ? t('1 photo')
                : t('{0} photos', [receipt.photo_ids.length])
            }
          />
        )}
      </View>
      {receipt.condition !== 'GOOD' && !!receipt.note && (
        <Text numberOfLines={2} style={[styles.small, { color: info.ink }]}>
          {receipt.note}
        </Text>
      )}
    </Pressable>
  );
}

type PhotoTile = {
  key: string;
  id?: string;
  uri: string;
  status: 'uploading' | 'done' | 'error';
  error?: string;
  requestId: string;
  asset?: ImagePicker.ImagePickerAsset;
};

export function GoodsEntryScreen() {
  useLocale();
  const route = useRoute<RouteProp<Routes, 'GoodsEntry'>>();
  const id = route.params?.id;
  const base = useGoodsBase();
  const existing = useResource<Receipt>(`${base}/${id ?? ''}`, false, !!id);
  if (id && !existing.data)
    return (
      <Page>
        <Heading title={t('Edit delivery')} />
        <ErrorText message={existing.error} />
        {existing.loading && <Loading />}
      </Page>
    );
  return <GoodsForm key={id ?? 'new'} initial={existing.data ?? undefined} />;
}

function GoodsForm({ initial }: { initial?: Receipt }) {
  const navigation = useNavigation<Navigation>();
  const { api, selected } = useAuth();
  const base = useGoodsBase();
  const today = dateInZone(selected!.shop.timezone);
  const [receivedOn, setReceivedOn] = useState(initial?.received_on ?? today);
  const [dateDraft, setDateDraft] = useState(initial?.received_on ?? today);
  const [supplier, setSupplier] = useState(initial?.supplier ?? '');
  const [transporter, setTransporter] = useState(initial?.transporter ?? '');
  const [lr, setLr] = useState(initial?.lr_number ?? '');
  const [lrQuery, setLrQuery] = useState(initial?.lr_number ?? '');
  const [parcels, setParcels] = useState(initial?.parcels ? String(initial.parcels) : '');
  const [billNo, setBillNo] = useState(initial?.supplier_bill_no ?? '');
  const [billAmount, setBillAmount] = useState(
    initial?.bill_amount_paise ? (initial.bill_amount_paise / 100).toFixed(2) : '',
  );
  const [condition, setCondition] = useState<Condition>(initial?.condition ?? 'GOOD');
  const [note, setNote] = useState(initial?.note ?? '');
  const [photos, setPhotos] = useState<PhotoTile[]>(
    (initial?.photo_ids ?? []).map((photoId) => ({
      key: photoId,
      id: photoId,
      uri: '',
      status: 'done',
      requestId: photoId,
    })),
  );
  const [photoError, setPhotoError] = useState('');
  const [focus, setFocus] = useState<'supplier' | 'transporter' | null>(null);
  const saveRequest = useRef(requestId('goods'));
  const action = useAction();
  const [saved, setSaved] = useState(false);
  const suggestions = useResource<{ suppliers: string[]; transporters: string[] }>(
    `${base}/suggestions`,
  );
  useEffect(() => {
    const timer = setTimeout(() => setLrQuery(lr.trim()), 400);
    return () => clearTimeout(timer);
  }, [lr]);
  const duplicates = useResource<{
    matches: { id: string; received_on: string; supplier: string; lr_number: string }[];
  }>(
    `${base}/lr-check?lr=${encodeURIComponent(lrQuery)}&exclude=${initial?.id ?? ''}`,
    false,
    lrQuery.replace(/[^0-9a-z]/gi, '').length >= 3,
  );
  const amountPaise = billAmount ? parseRupees(billAmount) : null;
  const parcelCount = parcels ? Number(parcels) : null;
  const errors = {
    date: !DAY.test(receivedOn)
      ? t('Enter the date as YYYY-MM-DD.')
      : receivedOn > today
        ? t('Date received cannot be in the future.')
        : '',
    supplier: supplier.trim().length < 2 ? t('Enter the supplier name.') : '',
    parcels:
      parcels && !(Number.isInteger(parcelCount) && parcelCount! >= 1 && parcelCount! <= 10000)
        ? t('Enter a whole number of parcels.')
        : '',
    amount:
      billAmount && (amountPaise === null || amountPaise <= 0)
        ? t('Enter a valid amount with up to two decimal places.')
        : '',
    note:
      condition !== 'GOOD' && note.trim().length < 2 ? t('Describe what is short or damaged.') : '',
  };
  const uploading = photos.some((photo) => photo.status === 'uploading');
  const failed = photos.some((photo) => photo.status === 'error');
  const valid = Object.values(errors).every((message) => !message) && !uploading && !failed;
  const snapshot = JSON.stringify([
    receivedOn,
    supplier.trim(),
    transporter.trim(),
    lr.trim(),
    parcels,
    billNo.trim(),
    billAmount,
    condition,
    note.trim(),
    photos.map((photo) => photo.id ?? photo.key),
  ]);
  const [baseline] = useState(snapshot);
  const dirty = snapshot !== baseline && !saved;
  useUnsavedChanges(dirty);

  const setPhoto = (key: string, patch: Partial<PhotoTile>) =>
    setPhotos((old) => old.map((photo) => (photo.key === key ? { ...photo, ...patch } : photo)));
  const upload = async (tile: PhotoTile) => {
    const asset = tile.asset!;
    setPhoto(tile.key, { status: 'uploading', error: undefined });
    try {
      // Shrink on the phone first: a bill stays readable at 1600px and uploads quickly on mobile data.
      const context = ImageManipulator.manipulate(asset.uri);
      if (Math.max(asset.width, asset.height) > 1600)
        context.resize(asset.width >= asset.height ? { width: 1600 } : { height: 1600 });
      const image = await context.renderAsync();
      const result = await image.saveAsync({
        format: SaveFormat.JPEG,
        compress: 0.75,
        base64: true,
      });
      const uploaded = await api<{ id: string }>(
        `${base}/photos`,
        { request_id: tile.requestId, data: result.base64 },
        'POST',
      );
      setPhoto(tile.key, { id: uploaded.id, status: 'done', uri: result.uri });
    } catch (error) {
      setPhoto(tile.key, {
        status: 'error',
        error: error instanceof Error ? error.message : t('Photo upload failed.'),
      });
    }
  };
  const pick = async (source: 'camera' | 'library') => {
    setPhotoError('');
    const room = MAX_PHOTOS - photos.length;
    if (room <= 0) return;
    try {
      if (source === 'camera' && Platform.OS !== 'web') {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) {
          setPhotoError(
            t(
              'Allow camera access in your phone settings to take a photo, or choose one from the gallery.',
            ),
          );
          return;
        }
      }
      const options: ImagePicker.ImagePickerOptions = {
        mediaTypes: ['images'],
        quality: 1,
        exif: false,
        allowsMultipleSelection: source === 'library' && room > 1,
        selectionLimit: room,
      };
      const result =
        source === 'camera'
          ? await ImagePicker.launchCameraAsync(options)
          : await ImagePicker.launchImageLibraryAsync(options);
      if (result.canceled) return;
      const tiles = result.assets.slice(0, room).map((asset) => ({
        key: requestId('tile'),
        uri: asset.uri,
        status: 'uploading' as const,
        requestId: requestId('photo'),
        asset,
      }));
      setPhotos((old) => [...old, ...tiles]);
      await Promise.all(tiles.map(upload));
    } catch (error) {
      setPhotoError(error instanceof Error ? error.message : t('Photo upload failed.'));
    }
  };
  const save = () =>
    void action.run(async () => {
      const body = {
        received_on: receivedOn,
        supplier: supplier.trim(),
        transporter: transporter.trim(),
        lr_number: lr.trim(),
        parcels: parcelCount,
        supplier_bill_no: billNo.trim(),
        bill_amount_paise: amountPaise,
        condition,
        note: note.trim(),
        photo_ids: photos.map((photo) => photo.id!),
      };
      try {
        const result = initial
          ? await api<Receipt>(
              `${base}/${initial.id}`,
              { ...body, revision: initial.revision },
              'PUT',
            )
          : await api<Receipt>(base, { ...body, request_id: saveRequest.current }, 'POST');
        setSaved(true);
        if (initial) navigation.goBack();
        else navigation.replace('GoodsDetail', { id: result.id });
      } catch (error) {
        // A refused request will never succeed as sent; a fresh ID lets the corrected form save.
        if (error instanceof ApiError && error.status < 500)
          saveRequest.current = requestId('goods');
        throw error;
      }
    });
  const supplierOptions = (suggestions.data?.suppliers ?? [])
    .filter(
      (name) =>
        name.toLowerCase().includes(supplier.trim().toLowerCase()) &&
        name.toLowerCase() !== supplier.trim().toLowerCase(),
    )
    .slice(0, 6);
  const transporterOptions = (suggestions.data?.transporters ?? [])
    .filter(
      (name) =>
        name.toLowerCase().includes(transporter.trim().toLowerCase()) &&
        name.toLowerCase() !== transporter.trim().toLowerCase(),
    )
    .slice(0, 6);
  const locked = action.busy;
  return (
    <Page wide>
      <View style={local.formColumn}>
        <Heading
          title={initial ? t('Edit delivery') : t('Record delivery')}
          subtitle={t('Note what arrived, how it came and attach the supplier bill.')}
        />

        <View style={[styles.card, local.section]}>
          <SectionTitle icon="calendar-outline" title={t('When and from whom')} />
          <View style={kit.wrap}>
            <CompactButton
              title={t('Today')}
              selected={receivedOn === today}
              disabled={locked}
              onPress={() => {
                setReceivedOn(today);
                setDateDraft(today);
              }}
            />
            <CompactButton
              title={t('Yesterday')}
              selected={receivedOn === shiftDate(today, -1)}
              disabled={locked}
              onPress={() => {
                setReceivedOn(shiftDate(today, -1));
                setDateDraft(shiftDate(today, -1));
              }}
            />
            <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: 200 }}>
              <CounterField
                label={t('Date received')}
                placeholder="YYYY-MM-DD"
                maxLength={10}
                value={dateDraft}
                editable={!locked}
                onChangeText={(value) => {
                  setDateDraft(value);
                  setReceivedOn(value);
                }}
              />
            </View>
          </View>
          {!!errors.date && DAY.test(receivedOn) && <ErrorText message={errors.date} />}
          <CounterField
            label={t('Supplier')}
            placeholder={t('e.g. Surat Textiles')}
            value={supplier}
            maxLength={100}
            editable={!locked}
            onFocus={() => setFocus('supplier')}
            onChangeText={setSupplier}
          />
          {focus === 'supplier' && supplierOptions.length > 0 && (
            <Suggestions options={supplierOptions} onPick={setSupplier} />
          )}
        </View>

        <View style={[styles.card, local.section]}>
          <SectionTitle
            icon="bus-outline"
            title={t('Transport')}
            hint={t('Leave blank for hand delivery or local pickup.')}
          />
          <CounterField
            label={t('Transporter / courier')}
            placeholder={t('e.g. VRL Logistics')}
            value={transporter}
            maxLength={100}
            editable={!locked}
            onFocus={() => setFocus('transporter')}
            onChangeText={setTransporter}
          />
          {focus === 'transporter' && transporterOptions.length > 0 && (
            <Suggestions options={transporterOptions} onPick={setTransporter} />
          )}
          <View style={local.pair}>
            <View style={{ flexGrow: 2, flexBasis: 200 }}>
              <CounterField
                label={t('LR / docket number')}
                placeholder={t('As printed on the LR copy')}
                value={lr}
                maxLength={40}
                autoCapitalize="characters"
                autoCorrect={false}
                editable={!locked}
                onFocus={() => setFocus(null)}
                onChangeText={setLr}
              />
            </View>
            <View style={{ flexGrow: 1, flexBasis: 150 }}>
              <Text style={styles.label}>{t('Parcels')}</Text>
              <View style={local.stepper}>
                <IconButton
                  name="remove"
                  compact
                  label={t('One parcel fewer')}
                  disabled={locked || !parcelCount || parcelCount <= 1}
                  onPress={() => setParcels(String(Math.max(1, (parcelCount ?? 1) - 1)))}
                />
                <CounterField
                  label={t('Number of parcels')}
                  placeholder="—"
                  value={parcels}
                  keyboardType="number-pad"
                  maxLength={5}
                  editable={!locked}
                  onChangeText={(value) => setParcels(value.replace(/[^0-9]/g, ''))}
                />
                <IconButton
                  name="add"
                  compact
                  label={t('One parcel more')}
                  disabled={locked}
                  onPress={() => setParcels(String((parcelCount ?? 0) + 1))}
                />
              </View>
            </View>
          </View>
          <ErrorText message={errors.parcels} />
          {!!duplicates.data?.matches.length && lrQuery === lr.trim() && (
            <Notice
              title={t('This LR number is already recorded')}
              message={t('{0} from {1}. Save only if this is a separate part of that shipment.', [
                dayLabel(duplicates.data.matches[0].received_on, today),
                duplicates.data.matches[0].supplier,
              ])}
            >
              <CompactButton
                title={t('View earlier delivery')}
                onPress={() =>
                  navigation.push('GoodsDetail', { id: duplicates.data!.matches[0].id })
                }
              />
            </Notice>
          )}
        </View>

        <View style={[styles.card, local.section]}>
          <SectionTitle
            icon="document-text-outline"
            title={t('Supplier bill')}
            hint={t(
              'Optional. For reference only; it is not added to the cashbook or supplier dues.',
            )}
          />
          <View style={local.pair}>
            <View style={{ flexGrow: 1, flexBasis: 160 }}>
              <CounterField
                label={t('Bill number')}
                placeholder={t('e.g. ST/889')}
                value={billNo}
                maxLength={40}
                autoCorrect={false}
                editable={!locked}
                onFocus={() => setFocus(null)}
                onChangeText={setBillNo}
              />
            </View>
            <View style={{ flexGrow: 1, flexBasis: 160 }}>
              <CounterField
                label={t('Bill amount (₹)')}
                placeholder="0.00"
                value={billAmount}
                keyboardType="decimal-pad"
                maxLength={12}
                editable={!locked}
                onFocus={() => setFocus(null)}
                onChangeText={setBillAmount}
              />
            </View>
          </View>
          <ErrorText message={errors.amount} />
        </View>

        <View style={[styles.card, local.section]}>
          <SectionTitle icon="clipboard-outline" title={t('Condition on arrival')} />
          <View style={local.conditions}>
            {(['GOOD', 'SHORT', 'DAMAGED'] as const).map((value) => {
              const info = conditionInfo(value);
              const active = condition === value;
              return (
                <Pressable
                  key={value}
                  accessibilityRole="button"
                  accessibilityLabel={info.label}
                  accessibilityState={{ selected: active, disabled: locked }}
                  disabled={locked}
                  onPress={() => setCondition(value)}
                  style={({ pressed }) => [
                    local.condition,
                    active && { borderColor: info.ink, backgroundColor: colors.white },
                    { opacity: pressed ? 0.75 : 1 },
                  ]}
                >
                  <Ionicons name={info.icon} size={22} color={active ? info.ink : colors.muted} />
                  <Text style={[local.conditionLabel, active && { color: info.ink }]}>
                    {info.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Field
            label={condition === 'GOOD' ? t('Note (optional)') : t('What is short or damaged?')}
            placeholder={
              condition === 'GOOD'
                ? t('Anything worth remembering about this delivery')
                : t('e.g. 1 bundle wet, 2 pieces missing from box 3')
            }
            value={note}
            required={condition !== 'GOOD'}
            minLength={2}
            multiline
            maxLength={500}
            editable={!locked}
            onFocus={() => setFocus(null)}
            onChangeText={setNote}
          />
        </View>

        <View style={[styles.card, local.section]}>
          <SectionTitle
            icon="camera-outline"
            title={t('Photos')}
            hint={t('Up to 4: the supplier bill, LR copy or damaged parcels.')}
          />
          {photos.length > 0 && (
            <View style={local.photoGrid}>
              {photos.map((photo) => (
                <View
                  key={photo.key}
                  accessible
                  accessibilityLabel={
                    photo.status === 'done'
                      ? t('Photo attached')
                      : photo.status === 'uploading'
                        ? t('Uploading photo')
                        : t('Photo upload failed.')
                  }
                  style={local.photoTile}
                >
                  {photo.uri ? (
                    <Image source={{ uri: photo.uri }} style={local.photoImage} />
                  ) : (
                    <StoredPhoto id={photo.id!} style={local.photoImage} />
                  )}
                  {photo.status === 'uploading' && (
                    <View style={local.photoOverlay}>
                      <ActivityIndicator color={colors.white} />
                    </View>
                  )}
                  {photo.status === 'error' && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('Retry photo upload')}
                      onPress={() => void upload(photo)}
                      style={[local.photoOverlay, { backgroundColor: 'rgba(165,53,53,0.75)' }]}
                    >
                      <Ionicons name="refresh" size={22} color={colors.white} />
                      <Text style={local.overlayText}>{t('Retry')}</Text>
                    </Pressable>
                  )}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('Remove photo')}
                    disabled={locked}
                    onPress={() => setPhotos((old) => old.filter((item) => item.key !== photo.key))}
                    style={local.photoRemove}
                  >
                    <Ionicons name="close" size={16} color={colors.white} />
                  </Pressable>
                </View>
              ))}
            </View>
          )}
          {photos
            .filter((photo) => photo.status === 'error')
            .slice(0, 1)
            .map((photo) => (
              <ErrorText key={photo.key} message={photo.error ?? ''} />
            ))}
          <ErrorText message={photoError} />
          <View style={kit.wrap}>
            <CompactButton
              icon="camera-outline"
              title={t('Take photo')}
              disabled={locked || photos.length >= MAX_PHOTOS}
              onPress={() => void pick('camera')}
            />
            <CompactButton
              icon="images-outline"
              title={t('Choose from gallery')}
              disabled={locked || photos.length >= MAX_PHOTOS}
              onPress={() => void pick('library')}
            />
          </View>
        </View>

        <ErrorText message={action.error} />
        {uploading && <Text style={styles.small}>{t('Wait for photos to finish uploading.')}</Text>}
        {failed && !uploading && (
          <Text style={styles.small}>{t('Retry or remove the photo that failed to upload.')}</Text>
        )}
        <Button
          title={initial ? t('Save changes') : t('Save delivery')}
          busy={action.busy}
          disabled={!valid}
          validationMessage={
            !valid
              ? errors.supplier ||
                errors.date ||
                errors.parcels ||
                errors.amount ||
                errors.note ||
                (uploading
                  ? t('Wait for photos to finish uploading.')
                  : failed
                    ? t('Retry or remove the photo that failed to upload.')
                    : '')
              : undefined
          }
          onPress={save}
        />
        <Text style={[styles.small, { textAlign: 'center' }]}>
          {t(
            'Recorded by {0}. Everyone with access can see who recorded and changed each delivery.',
            [initial?.created_by.name ?? (selected!.worker_name || t('you'))],
          )}
        </Text>
      </View>
    </Page>
  );
}

function SectionTitle({
  icon,
  title,
  hint,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  title: string;
  hint?: string;
}) {
  return (
    <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
      <View style={local.sectionIcon}>
        <Ionicons name={icon} size={18} color={colors.green} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={styles.heading}>{title}</Text>
        {!!hint && <Text style={styles.small}>{hint}</Text>}
      </View>
    </View>
  );
}

function Suggestions({ options, onPick }: { options: string[]; onPick: (value: string) => void }) {
  return (
    <View style={kit.wrap}>
      <Text style={styles.small}>{t('Previously used:')}</Text>
      {options.map((option) => (
        <CompactButton key={option} title={option} subtle onPress={() => onPick(option)} />
      ))}
    </View>
  );
}

function StoredPhoto({
  id,
  size = 'thumb',
  style,
}: {
  id: string;
  size?: 'thumb' | 'full';
  style: object;
}) {
  const base = useGoodsBase();
  const photo = useResource<{ data: string; width: number; height: number }>(
    `${base}/photos/${id}?size=${size}`,
  );
  if (!photo.data)
    return (
      <View style={[style, local.photoPlaceholder]}>
        {photo.error ? (
          <Ionicons name="image-outline" size={22} color={colors.muted} />
        ) : (
          <ActivityIndicator color={colors.green} />
        )}
      </View>
    );
  return (
    <Image
      accessibilityLabel={t('Delivery photo')}
      source={{ uri: `data:image/jpeg;base64,${photo.data.data}` }}
      style={style}
      resizeMode={size === 'full' ? 'contain' : 'cover'}
    />
  );
}

function PhotoViewer({ ids, index, close }: { ids: string[]; index: number; close: () => void }) {
  const insets = useSafeAreaInsets();
  const [current, setCurrent] = useState(index);
  return (
    <Modal visible animationType="fade" onRequestClose={close}>
      <View
        style={[local.viewer, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 8 }]}
      >
        <View style={local.viewerBar}>
          <Text style={[local.overlayText, { flex: 1 }]}>
            {t('Photo {0} of {1}', [current + 1, ids.length])}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('Close photo')}
            onPress={close}
            style={local.viewerButton}
          >
            <Ionicons name="close" size={24} color={colors.white} />
          </Pressable>
        </View>
        <StoredPhoto key={ids[current]} id={ids[current]} size="full" style={local.viewerImage} />
        {ids.length > 1 && (
          <View style={[local.viewerBar, { justifyContent: 'center', gap: 24 }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('Previous photo')}
              disabled={current === 0}
              onPress={() => setCurrent(current - 1)}
              style={[local.viewerButton, current === 0 && { opacity: 0.3 }]}
            >
              <Ionicons name="chevron-back" size={24} color={colors.white} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('Next photo')}
              disabled={current === ids.length - 1}
              onPress={() => setCurrent(current + 1)}
              style={[local.viewerButton, current === ids.length - 1 && { opacity: 0.3 }]}
            >
              <Ionicons name="chevron-forward" size={24} color={colors.white} />
            </Pressable>
          </View>
        )}
      </View>
    </Modal>
  );
}

const FIELD_LABELS: Record<string, () => string> = {
  received_on: () => t('Date received'),
  supplier: () => t('Supplier'),
  transporter: () => t('Transporter / courier'),
  lr_number: () => t('LR / docket number'),
  parcels: () => t('Parcels'),
  supplier_bill_no: () => t('Bill number'),
  bill_amount_paise: () => t('Bill amount'),
  condition: () => t('Condition'),
  note: () => t('Note'),
  photos: () => t('Photos'),
};
function changeValue(field: string, value: unknown) {
  if (value === null || value === undefined || value === '') return '—';
  if (field === 'bill_amount_paise') return rupees(value as number);
  if (field === 'condition') return conditionInfo(value as Condition).label;
  return String(value);
}

export function GoodsDetailScreen() {
  useLocale();
  const route = useRoute<RouteProp<Routes, 'GoodsDetail'>>();
  const navigation = useNavigation<Navigation>();
  const { api, selected } = useAuth();
  const base = useGoodsBase();
  const today = dateInZone(selected!.shop.timezone);
  const detail = useResource<Receipt>(`${base}/${route.params.id}`, 30000);
  const [viewing, setViewing] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [reason, setReason] = useState('');
  const action = useAction();
  const receipt = detail.data;
  if (!receipt)
    return (
      <Page>
        <Heading title={t('Delivery')} />
        <ErrorText message={detail.error} />
        {detail.loading && <Loading />}
      </Page>
    );
  const info = conditionInfo(receipt.condition);
  return (
    <Page wide refresh={detail.refresh}>
      <View style={local.formColumn}>
        <View style={{ gap: 8 }}>
          <Text style={[kit.badge, info.badge, { alignSelf: 'flex-start' }]}>{info.label}</Text>
          <Heading title={receipt.supplier} subtitle={dayLabel(receipt.received_on, today)} />
        </View>
        {receipt.condition !== 'GOOD' && (
          <Notice
            tone={receipt.condition === 'DAMAGED' ? 'bad' : 'warn'}
            title={
              receipt.condition === 'DAMAGED' ? t('Damaged on arrival') : t('Short on arrival')
            }
            message={receipt.note}
          />
        )}
        <View style={[styles.card, { gap: 2 }]}>
          <InfoRow label={t('Date received')} value={dayLabel(receipt.received_on)} />
          <InfoRow label={t('Transporter / courier')} value={receipt.transporter || '—'} />
          <InfoRow label={t('LR / docket number')} value={receipt.lr_number || '—'} />
          <InfoRow
            label={t('Parcels')}
            value={receipt.parcels === null ? '—' : String(receipt.parcels)}
          />
          <InfoRow label={t('Supplier bill number')} value={receipt.supplier_bill_no || '—'} />
          <InfoRow
            label={t('Bill amount')}
            value={receipt.bill_amount_paise ? rupees(receipt.bill_amount_paise) : '—'}
          />
          <InfoRow
            label={t('Recorded by')}
            value={`${receipt.created_by.name} · ${roleLabel(receipt.created_by.role)} · ${stamp(receipt.created_at, selected!.shop.timezone)}`}
          />
        </View>
        {receipt.condition === 'GOOD' && !!receipt.note && (
          <View style={[styles.card, { gap: 6 }]}>
            <Text style={styles.heading}>{t('Note')}</Text>
            <Text style={{ color: colors.ink, fontSize: 15, lineHeight: 22 }}>{receipt.note}</Text>
          </View>
        )}
        <View style={[styles.card, { gap: 10 }]}>
          <Text style={styles.heading}>{t('Photos')}</Text>
          {receipt.photo_ids.length === 0 ? (
            <Text style={styles.small}>{t('No photos attached.')}</Text>
          ) : (
            <View style={local.photoGrid}>
              {receipt.photo_ids.map((photoId, index) => (
                <Pressable
                  key={photoId}
                  accessibilityRole="button"
                  accessibilityLabel={t('Open photo {0}', [index + 1])}
                  onPress={() => setViewing(index)}
                  style={local.photoTile}
                >
                  <StoredPhoto id={photoId} style={local.photoImage} />
                </Pressable>
              ))}
            </View>
          )}
        </View>
        {!!receipt.history?.length && (
          <View style={[styles.card, { gap: 4 }]}>
            <Text style={styles.heading}>{t('Change history')}</Text>
            {[...receipt.history].reverse().map((entry, index) => (
              <View key={index} style={kit.listRow}>
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={local.historyTitle}>
                    {t('Changed by {0} · {1}', [
                      entry.by.name,
                      stamp(entry.at, selected!.shop.timezone),
                    ])}
                  </Text>
                  {Object.entries(entry.changes).map(([field, change]) => (
                    <Text key={field} style={styles.small}>
                      {(FIELD_LABELS[field]?.() ?? field) +
                        ': ' +
                        changeValue(field, change.from) +
                        ' → ' +
                        changeValue(field, change.to)}
                    </Text>
                  ))}
                </View>
              </View>
            ))}
          </View>
        )}
        {receipt.can_edit && (
          <Button
            title={t('Edit delivery')}
            secondary
            onPress={() => navigation.navigate('GoodsEntry', { id: receipt.id })}
          />
        )}
        {receipt.can_delete && (
          <View style={[styles.card, { gap: 10, borderColor: '#F0D4D4' }]}>
            {!deleting ? (
              <CompactButton
                title={t('Delete delivery')}
                icon="trash-outline"
                danger
                onPress={() => setDeleting(true)}
              />
            ) : (
              <>
                <Text style={[styles.heading, { color: colors.red }]}>
                  {t('Delete this delivery?')}
                </Text>
                <Text style={styles.small}>
                  {t('It leaves the register but is kept with its photos for your records.')}
                </Text>
                <Field
                  label={t('Reason for deleting')}
                  placeholder={t('e.g. Entered twice')}
                  value={reason}
                  maxLength={300}
                  onChangeText={setReason}
                />
                <ErrorText message={action.error} />
                <View style={kit.wrap}>
                  <CompactButton
                    title={t('Confirm delete')}
                    danger
                    disabled={reason.trim().length < 2 || action.busy}
                    onPress={() =>
                      void action.run(async () => {
                        await api(
                          `${base}/${receipt.id}/delete`,
                          { revision: receipt.revision, reason: reason.trim() },
                          'POST',
                        );
                        navigation.goBack();
                      })
                    }
                  />
                  <CompactButton title={t('Cancel')} subtle onPress={() => setDeleting(false)} />
                </View>
              </>
            )}
          </View>
        )}
        <Text style={styles.small}>
          {t('This record does not change stock, the cashbook or supplier dues.')}
        </Text>
      </View>
      {viewing !== null && (
        <PhotoViewer ids={receipt.photo_ids} index={viewing} close={() => setViewing(null)} />
      )}
    </Page>
  );
}

const local = StyleSheet.create({
  homeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 16,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 18,
  },
  homeIcon: {
    backgroundColor: moneyTones.transfer.soft,
    width: 46,
    height: 46,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  formColumn: { gap: 16, width: '100%', maxWidth: 760, alignSelf: 'center' },
  section: { gap: 12 },
  sectionIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: colors.mint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' },
  stepper: { flexDirection: 'row', alignItems: 'flex-end', gap: 4 },
  conditions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  condition: {
    flexGrow: 1,
    flexBasis: 120,
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: colors.line,
    backgroundColor: colors.background,
  },
  conditionLabel: { fontSize: 15, fontWeight: '600', color: colors.ink },
  photoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  photoTile: {
    width: 104,
    height: 104,
    borderRadius: 14,
    overflow: 'hidden',
    backgroundColor: colors.background,
  },
  photoImage: { width: '100%', height: '100%' },
  photoPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  photoOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    backgroundColor: 'rgba(18,60,49,0.45)',
  },
  overlayText: { color: colors.white, fontSize: 13, fontWeight: '600' },
  photoRemove: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyTitle: { fontSize: 14, fontWeight: '600', color: colors.ink },
  viewer: { flex: 1, backgroundColor: '#0E1512', gap: 8 },
  viewerBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16 },
  viewerButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  viewerImage: { flex: 1, width: '100%' },
});
