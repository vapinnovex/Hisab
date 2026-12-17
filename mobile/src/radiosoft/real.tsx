import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { ApiError } from '../api';
import { useAuth } from '../auth';
import { useAction, useResource } from '../hooks';
import { Routes, Worker } from '../types';
import { t, useLocale } from '../i18n';
import {
  Avatar,
  Button,
  Card,
  colors,
  ErrorText,
  Field,
  Heading,
  IconButton,
  Loading,
  Page,
  styles,
} from '../components/ui';
import { FilterChips, matchesPerson, SearchField } from '../components/ListControls';
import { moneyTones } from '../components/moneyTone';
import { useUnsavedChanges } from '../pwa';
import { CompactButton, CounterField, InfoRow, kit, Notice, Tone, toneColor } from './kit';

type Scope = {
  source_id: string;
  generation: string;
  database: string;
  firm_codes: number[];
  invoice_types: number[];
  tracking_from: string;
  capture_from: string;
  capture_until: string;
};
type Status = {
  connection: string;
  can_map: boolean;
  can_view: boolean;
  can_collect: boolean;
  can_correct: boolean;
  scope: Scope;
  enabled: boolean;
  paired: boolean;
  manager_view: boolean;
  manager_map: boolean;
  manager_collect: boolean;
  manager_correct: boolean;
  last_contact: string | null;
  last_successful_sync: string | null;
  scan_request_id: string | null;
  scan_completed_id: string | null;
  scan_failed_id?: string | null;
  scan_pending: boolean;
  health: {
    pending_observations: number;
    status: string;
    last_successful_source_read: string | null;
    last_fast_source_read?: string | null;
    source_error?: string | null;
    connector_version?: string;
  } | null;
  coverage: string;
};
type Person = {
  id: string;
  ref: string;
  name: string;
  worker_id: string | null;
  revision: number;
  not_used?: boolean;
};
type Directory = {
  people: Person[];
  workers: { id: string; name: string }[];
  history_policy: string;
};
type Allocation = { method: string; amount_paise: number };
type Bill = {
  id: string;
  key: { invoice_no: string };
  business_date: string;
  source_time_raw?: string;
  signed_source_payable: string | null;
  owed_to_customer: string | null;
  settlement_status: string;
  collection_revision: number;
  collection_status: string;
  collection_payable_paise: number | null;
  collection_collected_paise: number;
  collection_outstanding_paise: number | null;
  collection_method_totals: Record<string, number>;
  collection_eligible: boolean;
  /** Number of RadioSoft versions seen; sent with payments so a stale amount is refused. */
  collection_source_version?: number;
  /** A payment still counted on this bill was recorded before its latest RadioSoft edit. */
  collection_recorded_before_edit?: boolean;
  collection_events: {
    id: string;
    action: string;
    allocations: Allocation[];
    reversed: boolean;
    at: string;
    actor_role: string;
  }[];
  collection_notes?: { id: string; text: string; at: string }[];
  historical: boolean;
  source_changed: boolean;
  lines?: {
    raw: Record<string, string | number | null>;
    salesperson_ref: string | null;
    salesperson_name: string;
    attribution_status: string;
    worker_name?: string | null;
  }[];
};
type Queue = 'ALL' | 'PENDING' | 'PARTIAL' | 'PAID' | 'REVIEW';
type BillList = {
  bills: Bill[];
  next_cursor: string | null;
  counts: Record<Queue, number>;
  summary: {
    bill_count: number;
    source_total: string;
    eligible_bill_count: number;
    payable_paise: number;
    collected_paise: number;
    outstanding_paise: number;
    method_totals?: Record<string, number>;
  };
};
type Report = {
  rows: {
    bill_id: string;
    line_index: number;
    business_date: string;
    worker_id: string | null;
    salesperson_ref: string | null;
    item: string | null;
    quantity: string | number | null;
    source_item_net: string | null;
    salesperson_name: string;
  }[];
  worker_names?: Record<string, string>;
  policy: string;
};
type Method = 'CASH' | 'UPI' | 'CARD';
type Section = 'bills' | 'links' | 'sales' | 'connection';

const METHODS: Method[] = ['CASH', 'UPI', 'CARD'];
const NO_AMOUNTS: Record<Method, string> = { CASH: '', UPI: '', CARD: '' };
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const denied = (status?: number) => status === 401 || status === 403;
const entryTitle = 'Live RadioSoft bills & collections';
const newRequestId = () => `real_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

function rupees(paise: number | null) {
  return paise === null ? t('Needs amount review') : `₹${(paise / 100).toFixed(2)}`;
}
function parseAmount(value: string) {
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(value))
    throw new Error(t('Enter a valid amount with up to two decimal places.'));
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
/** RadioSoft sends amounts as decimal text; convert for display totals only. */
function textToPaise(value: string | number | null | undefined) {
  const number = Number(value);
  return value === null || value === undefined || value === '' || !Number.isFinite(number)
    ? 0
    : Math.round(number * 100);
}
/** RadioSoft decimal text such as "-61" reads as "−₹61", never "₹-61". */
function sourceRupees(value: string) {
  return value.startsWith('-') ? `−₹${value.slice(1)}` : `₹${value}`;
}
function methodLabel(method: string) {
  return method === 'CASH'
    ? t('Cash')
    : method === 'UPI'
      ? t('UPI')
      : method === 'CARD'
        ? t('Card')
        : t('Method not recorded');
}
function shopDate(timezone: string, offset = 0) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const value = ['year', 'month', 'day']
    .map((k) => parts.find((p) => p.type === k)!.value)
    .join('-');
  return shiftDate(value, offset);
}
function shiftDate(day: string, offset: number) {
  const date = new Date(day + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
function dayLabel(day: string) {
  return new Date(day + 'T12:00:00Z').toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
function ago(value: string | null | undefined) {
  if (!value) return t('Never');
  const seconds = Math.max(0, (Date.now() - Date.parse(value)) / 1000);
  if (seconds < 60) return t('just now');
  if (seconds < 3600) return t('{0} min ago', [Math.floor(seconds / 60)]);
  if (seconds < 86400) return t('{0} h ago', [Math.floor(seconds / 3600)]);
  return new Date(value).toLocaleString();
}
function stamp(value: string | null | undefined) {
  return value ? `${ago(value)} · ${new Date(value).toLocaleString()}` : t('Never');
}
function roleLabel(role: string) {
  return role === 'OWNER' ? t('Owner') : role === 'MANAGER' ? t('Manager') : role;
}
function connectionLabel(connection: string) {
  return (
    {
      CONNECTED: t('Connected'),
      OFFLINE: t('Offline'),
      UNPAIRED: t('Not paired'),
      DISABLED: t('Stopped'),
    }[connection] || connection
  );
}
function collectionLabel(status: string) {
  return t(
    {
      AWAITING_COLLECTION: 'Pending',
      PARTIAL: 'Partially paid',
      PAID: 'Paid',
      OVERCOLLECTED: 'Excess / adjustment to review',
      HISTORICAL_REVIEW: 'Historical bill — review',
      AMOUNT_REVIEW: 'Needs amount review',
      SOURCE_REVIEW: 'Source changed — review before collection',
    }[status] || status,
  );
}

/** One plain-language answer to "can I trust these bills right now?" */
function connectionState(
  status: Status,
  timezone: string,
): {
  tone: Tone;
  title: string;
  detail: string;
} {
  if (!status.enabled)
    return {
      tone: 'off',
      title: t('Connector stopped'),
      detail: t('Connector is disabled. Open the Connection tab to resume.'),
    };
  if (!status.paired)
    return {
      tone: 'warn',
      title: t('Shop PC not paired'),
      detail: t('PC is unpaired. Open the Connection tab to pair it.'),
    };
  if (status.connection === 'OFFLINE')
    return {
      tone: 'bad',
      title: t('Shop PC offline'),
      detail: t('PC is disconnected. Check the shop PC and internet connection.'),
    };
  if (status.health?.status && status.health.status !== 'OK')
    return {
      tone: 'bad',
      title: t('RadioSoft read problem'),
      detail: t('Source read failed or is incomplete. Open the Connection tab for details.'),
    };
  const today = shopDate(timezone);
  if (today < status.scope.capture_from)
    return {
      tone: 'warn',
      title: t('Shop PC connected'),
      detail: t('Live capture starts on {0}.', [status.scope.capture_from]),
    };
  if (today >= status.scope.capture_until)
    return {
      tone: 'warn',
      title: t('Shop PC connected'),
      detail: t(
        'Today is outside the approved capture window (ends {0}, exclusive). Contact Hishob support.',
        [status.scope.capture_until],
      ),
    };
  const last = status.health?.last_fast_source_read ?? status.health?.last_successful_source_read;
  if (!last)
    return {
      tone: 'warn',
      title: t('Shop PC connected'),
      detail: t('Waiting for the first successful source read.'),
    };
  return {
    tone: 'ok',
    title: t('Shop PC connected'),
    detail: t('Read from RadioSoft {0} · uploaded {1} · {2} waiting to upload', [
      ago(last),
      ago(status.last_successful_sync),
      status.health?.pending_observations ?? 0,
    ]),
  };
}

const normalized = (value: string) =>
  value
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
/** Suggest a worker only when exactly one name clearly matches; never guess between several. */
function suggestWorker<W extends { id: string; name: string }>(name: string, workers: W[]) {
  const target = normalized(name);
  if (target.length < 2) return null;
  const exact = workers.filter((w) => normalized(w.name) === target);
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const first = target.split(' ')[0];
  const close = workers.filter((w) => {
    const candidate = normalized(w.name);
    return (
      (candidate.length >= 3 && (candidate.startsWith(target) || target.startsWith(candidate))) ||
      (first.length >= 3 && candidate.split(' ')[0] === first)
    );
  });
  return close.length === 1 ? close[0] : null;
}
function unlinkedCount(directory: Directory | null | undefined) {
  if (!directory) return undefined;
  return directory.people.filter(
    (p) => !p.not_used && !directory.workers.some((w) => w.id === p.worker_id),
  ).length;
}

export function RealRadioSoftEntry() {
  useLocale();
  const { selected, session } = useAuth();
  const navigation = useNavigation<NativeStackNavigationProp<Routes>>();
  const worker = session?.role === 'WORKER';
  const resource = useResource<
    Partial<Status> & { available?: boolean; enabled: boolean; paired?: boolean }
  >(
    `/shops/${selected?.shop_id ?? ''}/radiosoft-real/${worker ? 'availability' : 'status'}`,
    15000,
    !!selected,
  );
  if (!selected) return null;
  if (resource.loading || resource.error)
    return (
      <Card>
        <Text style={styles.heading}>{t(entryTitle)}</Text>
        <Text>
          {t(
            resource.loading
              ? 'Checking RadioSoft access…'
              : denied(resource.errorStatus)
                ? 'RadioSoft preview access was rejected. No preview data is shown.'
                : 'RadioSoft status is unavailable. Eligibility could not be checked.',
          )}
        </Text>
        <ErrorText message={resource.error} />
        {!!resource.error && (
          <Button
            title={t('Retry RadioSoft status')}
            busy={resource.refreshing}
            onPress={resource.refresh}
          />
        )}
      </Card>
    );
  // The server answers `available: false` for shops without an approved RadioSoft scope.
  if (!resource.data || resource.data.available === false || (worker && !resource.data.enabled))
    return null;
  const data = resource.data;
  const state: { tone: Tone; text: string } = worker
    ? { tone: 'ok', text: t('Items credited to you from RadioSoft bills') }
    : !data.enabled
      ? { tone: 'warn', text: t('Setup needed') }
      : !data.paired
        ? { tone: 'warn', text: t('Shop PC not paired') }
        : data.connection === 'CONNECTED'
          ? { tone: 'ok', text: t('Shop PC connected') }
          : { tone: 'bad', text: t('Shop PC offline') };
  const title = t(worker ? 'My attributed sales' : entryTitle);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={() => navigation.navigate('RadioSoftReal')}
      style={({ pressed }) => [sx.entryCard, { opacity: pressed ? 0.75 : 1 }]}
    >
      <View style={sx.entryIcon}>
        <Ionicons
          name={worker ? 'ribbon-outline' : 'receipt-outline'}
          size={24}
          color={colors.green}
        />
      </View>
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={styles.heading}>{title}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {!worker && <View style={[kit.dot, { backgroundColor: toneColor[state.tone] }]} />}
          <Text style={styles.small}>{state.text}</Text>
        </View>
      </View>
      <Ionicons name="chevron-forward" size={20} color={colors.green} />
    </Pressable>
  );
}

export function RadioSoftReal() {
  const { selected, session } = useAuth();
  return <RealPreview key={`${selected?.shop_id}:${session?.role}`} />;
}

function RealPreview() {
  useLocale();
  const { selected, session } = useAuth();
  const base = `/shops/${selected!.shop_id}/radiosoft-real`;
  const timezone = selected!.shop.timezone;
  const worker = session?.role === 'WORKER';
  const owner = session?.role === 'OWNER';
  const status = useResource<Status>(base + '/status', 5000, !worker);
  const canMap = !!status.data?.can_map;
  const directory = useResource<Directory>(base + '/salespeople', 15000, canMap);
  const [section, setSection] = useState<Section | null>(null);
  const initial = status.data
    ? status.data.can_view && status.data.enabled
      ? 'bills'
      : 'connection'
    : null;
  // Fix the starting tab once; later status changes (such as confirming setup) never move the owner.
  if (section === null && initial) setSection(initial);
  const workerNames = useMemo(
    () => new Map((directory.data?.workers ?? []).map((w) => [w.id, w.name])),
    [directory.data],
  );
  if (worker)
    return (
      <Page wide>
        <Heading
          title={t('My attributed sales')}
          subtitle={t(
            'Items from RadioSoft bills credited to you. Amounts are item prices before bill discounts.',
          )}
        />
        <SalesReport base={base} timezone={timezone} workerNames={workerNames} mine />
      </Page>
    );
  if (!status.data || denied(status.errorStatus))
    return (
      <Page>
        <Heading title={t(entryTitle)} />
        <Text>
          {t(
            status.loading
              ? 'Loading connection status…'
              : denied(status.errorStatus)
                ? 'RadioSoft preview access was rejected. No preview data is shown.'
                : 'Connection status is unavailable. Eligibility could not be checked.',
          )}
        </Text>
        <ErrorText message={status.error} />
        <Button
          title={t('Retry RadioSoft status')}
          busy={status.refreshing}
          onPress={status.refresh}
        />
      </Page>
    );
  const s = status.data;
  const needs = canMap ? unlinkedCount(directory.data) : undefined;
  const tabs: {
    key: Section;
    title: string;
    icon: React.ComponentProps<typeof Ionicons>['name'];
  }[] = [
    ...(s.can_view
      ? [{ key: 'bills' as const, title: t('Bills'), icon: 'receipt-outline' as const }]
      : []),
    ...(s.can_map
      ? [{ key: 'links' as const, title: t('Staff links'), icon: 'people-outline' as const }]
      : []),
    ...(s.can_view
      ? [{ key: 'sales' as const, title: t('Sales by staff'), icon: 'bar-chart-outline' as const }]
      : []),
    { key: 'connection', title: t('Connection'), icon: 'hardware-chip-outline' },
  ];
  const wanted: Section = section ?? (s.can_view && s.enabled ? 'bills' : 'connection');
  const active = tabs.some((tab) => tab.key === wanted) ? wanted : 'connection';
  const state = connectionState(s, timezone);
  return (
    <Page
      wide
      refresh={async () => {
        await Promise.all([status.refresh(), ...(canMap ? [directory.refresh()] : [])]);
      }}
    >
      <Heading
        title={t(entryTitle)}
        subtitle={t(
          'Bills are read from RadioSoft on your shop PC. Payments recorded here stay in Hishob and never change RadioSoft or the cashbook.',
        )}
      />
      <View style={sx.statusStrip}>
        <View style={[kit.dot, { backgroundColor: toneColor[state.tone], marginTop: 7 }]} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={sx.statusTitle}>{state.title}</Text>
          <Text style={styles.small}>{state.detail}</Text>
        </View>
      </View>
      {!!status.error && (
        <Notice
          tone="bad"
          message={t(
            'Connection status could not refresh. Showing previously authorized data; it may be stale.',
          )}
        />
      )}
      <ErrorText message={status.error} />
      {owner && <SetupChecklist status={s} needs={needs} go={setSection} />}
      <View style={kit.wrap}>
        {tabs.map((tab) => (
          <CompactButton
            key={tab.key}
            title={tab.title}
            icon={tab.icon}
            displayTitle={tab.key === 'links' && needs ? `${tab.title} · ${needs}` : undefined}
            selected={active === tab.key}
            onPress={() => setSection(tab.key)}
          />
        ))}
      </View>
      {active === 'bills' && (
        <Bills
          base={base}
          status={s}
          sourceDetail={state.detail}
          refreshStatus={status.refresh}
          refreshDirectory={canMap ? directory.refresh : undefined}
          needs={needs ?? 0}
          onLinks={() => setSection('links')}
        />
      )}
      {active === 'links' && (
        <Links
          base={base}
          directory={directory}
          canAddWorkers={!!selected!.permissions.add_workers}
        />
      )}
      {active === 'sales' && (
        <SalesReport base={base} timezone={timezone} workerNames={workerNames} />
      )}
      {active === 'connection' && (
        <Connection base={base} status={s} refresh={status.refresh} owner={owner} />
      )}
    </Page>
  );
}

function SetupChecklist({
  status,
  needs,
  go,
}: {
  status: Status;
  needs: number | undefined;
  go: (section: Section) => void;
}) {
  const steps: { done: boolean; title: string; detail: string; section: Section }[] = [
    {
      done: status.enabled,
      title: t('Confirm source and manager permissions'),
      detail: t('Check the shop PC, RadioSoft database and tracking date.'),
      section: 'connection',
    },
    {
      done: status.paired,
      title: t('Pair the shop PC'),
      detail: t('Enter a one-time code in the Hishob connector on the shop PC.'),
      section: 'connection',
    },
    {
      done: needs === 0 || (needs === undefined && status.enabled && status.paired),
      title: t('Link salespeople to staff'),
      detail: t('So each item sold is credited to the right worker.'),
      section: 'links',
    },
  ];
  if (steps.every((step) => step.done)) return null;
  const next = steps.findIndex((step) => !step.done);
  return (
    <View style={[styles.card, { gap: 4 }]}>
      <Text style={styles.heading}>{t('Finish RadioSoft setup')}</Text>
      {steps.map((step, index) => (
        <View key={step.title} style={sx.stepRow}>
          <Ionicons
            name={
              step.done
                ? 'checkmark-circle'
                : index === next
                  ? 'radio-button-on'
                  : 'ellipse-outline'
            }
            size={22}
            color={step.done ? colors.green : index === next ? colors.gold : colors.muted}
          />
          <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
            <Text style={[sx.stepTitle, step.done && { color: colors.muted }]}>{step.title}</Text>
            {index === next && <Text style={styles.small}>{step.detail}</Text>}
          </View>
          {index === next && (
            <CompactButton
              title={t('Go to step {0}', [index + 1])}
              displayTitle={t('Open')}
              onPress={() => go(step.section)}
            />
          )}
        </View>
      ))}
    </View>
  );
}

function Bills({
  base,
  status,
  sourceDetail,
  refreshStatus,
  refreshDirectory,
  needs,
  onLinks,
}: {
  base: string;
  status: Status;
  sourceDetail: string;
  refreshStatus: () => Promise<void>;
  refreshDirectory?: () => Promise<void>;
  needs: number;
  onLinks: () => void;
}) {
  const { api, selected } = useAuth();
  const timezone = selected!.shop.timezone;
  const refreshAction = useAction();
  const [refreshMessage, setRefreshMessage] = useState('');
  const refreshMounted = useRef(true);
  useEffect(() => {
    refreshMounted.current = true;
    return () => {
      refreshMounted.current = false;
    };
  }, []);
  const [dayMode, setDayMode] = useState<'today' | 'yesterday' | 'custom'>('today');
  const [today, setToday] = useState(() => shopDate(timezone));
  const [customDate, setCustomDate] = useState(today);
  const date =
    dayMode === 'custom' ? customDate : dayMode === 'today' ? today : shiftDate(today, -1);
  const [draftDate, setDraftDate] = useState(today);
  useEffect(() => {
    const timer = setInterval(() => setToday(shopDate(timezone)), 1000);
    return () => clearInterval(timer);
  }, [timezone]);
  const [search, setSearch] = useState('');
  const [draftSearch, setDraftSearch] = useState('');
  const [cursor, setCursor] = useState({ date, after: '' });
  const after = cursor.date === date ? cursor.after : '';
  const setAfter = (value: string) => setCursor({ date, after: value });
  useEffect(() => {
    if (draftSearch.trim() === search) return;
    const timer = setTimeout(() => {
      setSearch(draftSearch.trim());
      setCursor({ date: '', after: '' });
    }, 300);
    return () => clearTimeout(timer);
  }, [draftSearch, search]);
  const [billId, setBillId] = useState<string | null>(null);
  const [gridWidth, setGridWidth] = useState(0);
  const [queue, setQueue] = useState<Queue>('ALL');
  const columns = gridWidth >= 1120 ? 3 : gridWidth >= 720 ? 2 : 1;
  const bills = useResource<BillList>(
    `${base}/bills?business_date=${encodeURIComponent(date)}&search=${encodeURIComponent(search)}&collection_status=${queue}&after=${encodeURIComponent(after)}`,
    3000,
  );
  const refreshAll = () =>
    Promise.all([
      refreshStatus(),
      bills.refresh(),
      ...(refreshDirectory ? [refreshDirectory()] : []),
    ]);
  const pickDay = (mode: 'today' | 'yesterday' | 'custom', value: string) => {
    setDayMode(mode);
    setCustomDate(value);
    setDraftDate(value);
    setAfter('');
  };
  const requestPcRefresh = () =>
    void refreshAction.run(async () => {
      setRefreshMessage(t('Requesting a fresh read from the paired shop PC…'));
      const { request_id: requestId } = await api<{ request_id: string }>(
        `${base}/refresh`,
        {},
        'POST',
      );
      let completed = false;
      let failed = false;
      const deadline = Date.now() + 30000;
      for (let attempt = 0; attempt < 30 && Date.now() < deadline; attempt++) {
        if (!refreshMounted.current) return;
        let latest: Status;
        try {
          latest = await api<Status>(`${base}/status`);
        } catch (error) {
          if (error instanceof ApiError && denied(error.status)) await refreshStatus();
          throw error;
        }
        if (latest.scan_failed_id === requestId) {
          failed = true;
          break;
        }
        if (latest.scan_completed_id === requestId) {
          completed = true;
          break;
        }
        // Show arrivals while the PC continues its bounded scan/upload.
        await bills.refresh();
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if (!refreshMounted.current) return;
      await refreshAll();
      setRefreshMessage(
        t(
          failed
            ? 'The PC could not finish reading RadioSoft. Open the Connection tab for the source error; imported bills remain available.'
            : completed
              ? 'The latest-bills check finished. Older bills may still be catching up.'
              : 'The shop PC has not confirmed the scan yet. Check its connector and connection status.',
        ),
      );
    });
  const summary = bills.data?.summary;
  const methodTotals = summary?.method_totals
    ? [...METHODS, 'UNSPECIFIED']
        .filter((method) => (summary.method_totals![method] ?? 0) > 0)
        .map((method) => `${methodLabel(method)} ${rupees(summary.method_totals![method])}`)
    : [];
  return (
    <View style={{ gap: 14 }}>
      {needs > 0 && (
        <Notice
          title={
            needs === 1
              ? t('1 salesperson is not linked to staff')
              : t('{0} salespeople not linked to staff', [needs])
          }
          message={t('Their RadioSoft sales are not credited to anyone until you link them.')}
        >
          <CompactButton title={t('Link staff')} onPress={onLinks} />
        </Notice>
      )}
      <View style={sx.toolbar}>
        <View style={kit.wrap}>
          <IconButton
            name="chevron-back"
            compact
            label={t('Previous day')}
            onPress={() => pickDay('custom', shiftDate(date, -1))}
          />
          <CompactButton
            title={t('Today')}
            selected={dayMode === 'today'}
            onPress={() => pickDay('today', today)}
          />
          <CompactButton
            title={t('Yesterday')}
            selected={dayMode === 'yesterday'}
            onPress={() => pickDay('yesterday', shiftDate(today, -1))}
          />
          <IconButton
            name="chevron-forward"
            compact
            label={t('Next day')}
            disabled={date >= today}
            onPress={() => pickDay('custom', shiftDate(date, 1))}
          />
        </View>
        <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: 220 }}>
          <CounterField
            label={t('Bill date')}
            placeholder="YYYY-MM-DD"
            maxLength={10}
            value={dayMode === 'custom' ? draftDate : date}
            onChangeText={(value) => {
              setDraftDate(value);
              setCustomDate(DAY.test(value) ? value : date);
              setDayMode('custom');
              setAfter('');
            }}
          />
        </View>
        <View style={{ flexGrow: 2, flexBasis: 220 }}>
          <CounterField
            label={t('Search bill number')}
            placeholder={t('Bill number')}
            searchIcon
            value={draftSearch}
            maxLength={100}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            onChangeText={setDraftSearch}
          />
        </View>
      </View>
      <View style={styles.row}>
        <Text style={styles.heading}>{dayLabel(date)}</Text>
        <View style={kit.wrap}>
          <CompactButton
            icon="sync-outline"
            title={t('Refresh from shop PC')}
            displayTitle={refreshAction.busy ? t('Checking shop PC…') : undefined}
            disabled={refreshAction.busy || !status.paired || !status.enabled}
            onPress={requestPcRefresh}
          />
          <IconButton
            name="refresh"
            label={t('Refresh imported bills')}
            disabled={refreshAction.busy}
            onPress={() => void refreshAll()}
          />
        </View>
      </View>
      <ErrorText message={refreshAction.error} />
      {!!refreshMessage && <Text style={styles.small}>{refreshMessage}</Text>}
      {summary && (
        <View style={{ gap: 8 }}>
          <View style={kit.totals}>
            {(
              [
                [
                  t('RadioSoft bill total'),
                  sourceRupees(summary.source_total),
                  moneyTones.neutral.ink,
                ],
                [t('Collected'), rupees(summary.collected_paise), moneyTones.in.ink],
                [t('Pending'), rupees(summary.outstanding_paise), moneyTones.pending.ink],
                [t('Bills'), String(summary.bill_count), colors.ink],
              ] as const
            ).map(([title, value, color]) => (
              <View key={title} style={[kit.totalCell, gridWidth >= 720 && { flexBasis: '20%' }]}>
                <Text style={styles.small}>{title}</Text>
                <Text style={[kit.totalAmount, { color }]}>{value}</Text>
              </View>
            ))}
          </View>
          {methodTotals.length > 0 && (
            <Text style={styles.small}>
              {t('Collected by method: {0}', [methodTotals.join(' · ')])}
            </Text>
          )}
          {(bills.data?.counts.REVIEW ?? 0) > 0 && (
            <Text style={[styles.small, { color: moneyTones.out.ink }]}>
              {bills.data!.counts.REVIEW === 1
                ? t('1 bill needs review and is not counted in Collected or Pending.')
                : t('{0} bills need review and are not counted in Collected or Pending.', [
                    bills.data!.counts.REVIEW,
                  ])}
            </Text>
          )}
          <Text style={styles.small}>
            {t(
              'Imported totals may be incomplete while the shop PC is syncing. This source total is not added to Hishob cashbook sales.',
            )}
          </Text>
        </View>
      )}
      <FilterChips
        label={t('Bill status')}
        value={queue}
        onChange={(value) => {
          setQueue(value);
          setAfter('');
        }}
        options={[
          { value: 'ALL', label: t('All bills'), count: bills.data?.counts.ALL },
          {
            value: 'PENDING',
            label: t('Pending'),
            count: bills.data?.counts.PENDING,
            tone: 'pending',
          },
          {
            value: 'PARTIAL',
            label: t('Partially paid'),
            count: bills.data?.counts.PARTIAL,
            tone: 'pending',
          },
          { value: 'PAID', label: t('Paid'), count: bills.data?.counts.PAID, tone: 'in' },
          {
            value: 'REVIEW',
            label: t('Needs review'),
            count: bills.data?.counts.REVIEW,
            tone: 'out',
          },
        ]}
      />
      <ErrorText message={bills.error} />
      {!!bills.error && bills.data && (
        <Text style={styles.small}>
          {t('Could not refresh. These imported bills may be stale.')}
        </Text>
      )}
      {bills.loading && <Loading />}
      {bills.data?.bills.length === 0 && (
        <Card>
          <Text style={styles.heading}>
            {t(
              search
                ? 'No imported bills match this number and date.'
                : queue !== 'ALL'
                  ? 'No bills in this list for this date.'
                  : 'No imported bills for this date yet.',
            )}
          </Text>
          <Text style={styles.small}>{sourceDetail}</Text>
        </Card>
      )}
      {!!bills.data?.bills.length && (
        <View style={styles.row}>
          <Text style={styles.heading}>{t('Latest bills first')}</Text>
          <Text style={styles.small}>{t('{0} bills on this page', [bills.data.bills.length])}</Text>
        </View>
      )}
      <View style={kit.billGrid} onLayout={(event) => setGridWidth(event.nativeEvent.layout.width)}>
        {bills.data?.bills.map((bill) => (
          <View
            key={bill.id}
            testID={`real-bill-card-${bill.key.invoice_no}`}
            style={{
              width: gridWidth ? (gridWidth - 12 * (columns - 1)) / columns : '100%',
              minWidth: 0,
            }}
          >
            <BillCard
              base={base}
              bill={bill}
              canCollect={status.can_collect}
              refresh={bills.refresh}
              open={() => setBillId(bill.id)}
            />
          </View>
        ))}
      </View>
      <View style={kit.wrap}>
        {!!after && <CompactButton title={t('First page')} onPress={() => setAfter('')} />}
        {bills.data?.next_cursor && (
          <CompactButton
            title={t('Next bills')}
            onPress={() => setAfter(bills.data!.next_cursor!)}
          />
        )}
      </View>
      {billId && (
        <BillDetail
          base={base}
          id={billId}
          canCollect={status.can_collect}
          canCorrect={status.can_correct}
          refresh={bills.refresh}
          close={() => setBillId(null)}
        />
      )}
    </View>
  );
}

function StatusBadge({ bill }: { bill: Bill }) {
  const style =
    bill.collection_status === 'PAID'
      ? kit.paidBadge
      : bill.collection_status === 'AWAITING_COLLECTION' || bill.collection_status === 'PARTIAL'
        ? kit.dueBadge
        : bill.collection_status === 'HISTORICAL_REVIEW'
          ? kit.neutralBadge
          : kit.reviewBadge;
  return <Text style={[kit.badge, style]}>{collectionLabel(bill.collection_status)}</Text>;
}

/** Why a bill cannot take payments, in words a cashier can act on. */
function ReviewNotice({ bill }: { bill: Bill }) {
  const signed = bill.signed_source_payable === null ? null : Number(bill.signed_source_payable);
  switch (bill.collection_status) {
    case 'SOURCE_REVIEW':
      return (
        <Notice
          message={t(
            'This bill was edited in RadioSoft after import. Check it in RadioSoft; new payments are paused for this bill.',
          )}
        />
      );
    case 'HISTORICAL_REVIEW':
      return (
        <Notice
          tone="off"
          message={t(
            'This bill is from before collection tracking started. It is shown for reference only.',
          )}
        />
      );
    case 'OVERCOLLECTED':
      return (
        <Notice
          tone="bad"
          message={t(
            'More was recorded than the bill amount. Open the bill and reverse the incorrect entry.',
          )}
        />
      );
    case 'AMOUNT_REVIEW':
      if (signed !== null && signed < 0)
        return (
          <Notice
            tone="bad"
            title={t('Exchange or return')}
            message={t('Amount owed to customer: ₹{0}', [bill.owed_to_customer])}
          />
        );
      return (
        <Notice
          tone="off"
          message={
            signed === 0
              ? t('Zero-value bill. Nothing to collect.')
              : t('The bill amount could not be read for collection. Check it in RadioSoft.')
          }
        />
      );
    default:
      return null;
  }
}

/** A RadioSoft edit does not block collection; it only tells the cashier the amount was updated. */
function EditedNotice({ bill }: { bill: Bill }) {
  if (!bill.source_changed || bill.collection_status === 'SOURCE_REVIEW') return null;
  return (
    <Notice
      tone="off"
      title={t('Edited in RadioSoft')}
      message={
        bill.collection_recorded_before_edit
          ? t(
              'Amounts use the latest RadioSoft bill. Some payments were recorded before the edit — check the pending amount.',
            )
          : t('Amounts use the latest RadioSoft bill.')
      }
    />
  );
}

function salespeopleOf(bill: Bill) {
  return [
    ...new Set(
      (bill.lines ?? [])
        .map((line) => line.salesperson_name || line.salesperson_ref || '')
        .filter(Boolean),
    ),
  ];
}

function AmountBlock({ bill, large = true }: { bill: Bill; large?: boolean }) {
  const payable = bill.collection_payable_paise;
  const outstanding = bill.collection_outstanding_paise ?? 0;
  if (payable === null)
    return (
      <View style={kit.amounts}>
        <View style={{ gap: 4 }}>
          <Text style={styles.small}>{t('RadioSoft amount')}</Text>
          <Text style={[kit.balance, { color: moneyTones.neutral.ink }]}>
            {bill.signed_source_payable === null
              ? t('Unknown')
              : sourceRupees(bill.signed_source_payable)}
          </Text>
        </View>
      </View>
    );
  return (
    <View
      accessibilityLabel={t('Bill amount {0} · Collected {1} · Pending {2}', [
        rupees(payable),
        rupees(bill.collection_collected_paise),
        rupees(bill.collection_outstanding_paise),
      ])}
      style={kit.amounts}
    >
      <View style={{ gap: 4 }}>
        <Text style={styles.small}>
          {outstanding < 0 ? t('Excess / adjustment to review') : t('Pending amount')}
        </Text>
        <Text
          style={[
            kit.balance,
            !large && { fontSize: 24 },
            {
              color:
                outstanding > 0
                  ? moneyTones.pending.ink
                  : outstanding < 0
                    ? moneyTones.out.ink
                    : moneyTones.in.ink,
            },
          ]}
        >
          {rupees(Math.abs(outstanding))}
        </Text>
      </View>
      <View style={{ gap: 4 }}>
        <Text style={styles.small}>{t('Bill amount {0}', [rupees(payable)])}</Text>
        <Text style={styles.small}>
          {t('Collected {0}', [rupees(bill.collection_collected_paise)])}
        </Text>
      </View>
    </View>
  );
}

function BillCard({
  base,
  bill,
  canCollect,
  refresh,
  open,
}: {
  base: string;
  bill: Bill;
  canCollect: boolean;
  refresh: () => Promise<void>;
  open: () => void;
}) {
  const people = salespeopleOf(bill);
  const meta = [
    bill.source_time_raw?.trim() || '',
    people.length ? t('Sold by {0}', [people.join(', ')]) : '',
  ].filter(Boolean);
  const collectable =
    canCollect && bill.collection_eligible && (bill.collection_outstanding_paise ?? 0) > 0;
  return (
    <View style={[styles.card, kit.billCard]}>
      <View style={styles.row}>
        <Text style={[styles.heading, { flex: 1 }]}>{t('Bill {0}', [bill.key.invoice_no])}</Text>
        <StatusBadge bill={bill} />
      </View>
      {meta.length > 0 && <Text style={styles.small}>{meta.join(' · ')}</Text>}
      <AmountBlock bill={bill} />
      <ReviewNotice bill={bill} />
      <EditedNotice bill={bill} />
      {collectable && <CollectForm base={base} bill={bill} refresh={refresh} />}
      <CompactButton title={t('Open bill {0}', [bill.key.invoice_no])} onPress={open} />
    </View>
  );
}

function collectsMoney(body: Record<string, unknown>) {
  return body.action === 'RECEIVE' || body.action === 'MARK_PAID';
}

/** Idempotent ledger writes: an uncertain request is retried with the same body and request ID. */
function useLedger(base: string, bill: Bill, refresh: () => Promise<void>) {
  const { api } = useAuth();
  const action = useAction();
  const pending = useRef<Record<string, unknown> | null>(null);
  const onDone = useRef<(() => void) | undefined>(undefined);
  const [uncertain, setUncertain] = useState(false);
  useUnsavedChanges(uncertain);
  const send = (body?: Record<string, unknown>, done?: () => void) =>
    void action.run(async () => {
      if (!pending.current) {
        if (!body) return;
        pending.current = {
          request_id: newRequestId(),
          revision: bill.collection_revision,
          allocations: [],
          ...(collectsMoney(body) && bill.collection_source_version
            ? { source_version: bill.collection_source_version }
            : {}),
          ...body,
        };
        onDone.current = done;
      }
      setUncertain(true);
      try {
        await api(`${base}/bills/${bill.id}/collections`, pending.current, 'POST');
        pending.current = null;
        setUncertain(false);
        onDone.current?.();
      } catch (error) {
        if (error instanceof ApiError && error.status < 500) {
          pending.current = null;
          setUncertain(false);
        }
        throw error;
      } finally {
        await refresh();
      }
    });
  return { send, busy: action.busy, error: action.error, uncertain };
}

function CollectForm({
  base,
  bill,
  refresh,
  allowMarkPaid = false,
}: {
  base: string;
  bill: Bill;
  refresh: () => Promise<void>;
  allowMarkPaid?: boolean;
}) {
  const ledger = useLedger(base, bill, refresh);
  const [method, setMethod] = useState<Method | 'SPLIT'>('CASH');
  const [amounts, setAmounts] = useState(NO_AMOUNTS);
  const locked = ledger.uncertain || ledger.busy;
  const outstanding = bill.collection_outstanding_paise ?? 0;
  let allocations: { method: Method; amount_paise: number }[] = [];
  let valid = true;
  try {
    allocations = METHODS.filter((m) => amounts[m] !== '')
      .map((m) => ({ method: m, amount_paise: parseAmount(amounts[m]) }))
      .filter((allocation) => allocation.amount_paise > 0);
  } catch {
    valid = false;
  }
  const entered = allocations.reduce((sum, item) => sum + item.amount_paise, 0);
  const remaining = outstanding - entered;
  const typed = METHODS.some((m) => amounts[m] !== '');
  const reset = () => setAmounts(NO_AMOUNTS);
  return (
    <View style={{ gap: 10 }}>
      <ErrorText message={ledger.error} />
      <View style={kit.wrap}>
        {(['CASH', 'UPI', 'CARD', 'SPLIT'] as const).map((choice) => (
          <CompactButton
            key={choice}
            title={choice === 'SPLIT' ? t('Split payment') : methodLabel(choice)}
            displayTitle={choice === 'SPLIT' ? t('Split') : undefined}
            selected={method === choice}
            disabled={locked}
            onPress={() => {
              setMethod(choice);
              reset();
            }}
          />
        ))}
      </View>
      {method === 'SPLIT' ? (
        METHODS.map((choice) => (
          <CounterField
            key={choice}
            label={t('{0} amount', [methodLabel(choice)])}
            placeholder="0.00"
            value={amounts[choice]}
            keyboardType="decimal-pad"
            editable={!locked}
            onChangeText={(value) => setAmounts((old) => ({ ...old, [choice]: value }))}
          />
        ))
      ) : (
        <CounterField
          label={t('Receiving now')}
          placeholder="0.00"
          value={amounts[method]}
          keyboardType="decimal-pad"
          editable={!locked}
          onChangeText={(value) => setAmounts({ ...NO_AMOUNTS, [method]: value })}
          trailing={
            <CompactButton
              title={t('Use full balance')}
              subtle
              disabled={locked}
              onPress={() =>
                setAmounts({ ...NO_AMOUNTS, [method]: (outstanding / 100).toFixed(2) })
              }
            />
          }
        />
      )}
      {typed &&
        (valid ? (
          <Text style={[styles.small, remaining < 0 && { color: colors.red }]}>
            {remaining >= 0
              ? t('Remaining after this payment: {0}', [rupees(remaining)])
              : t('Amount is more than the pending balance by {0}.', [rupees(-remaining)])}
          </Text>
        ) : (
          <ErrorText message={t('Enter a valid amount with up to two decimal places.')} />
        ))}
      <Button
        title={t('Record payment')}
        tone={!valid || entered <= 0 || remaining < 0 ? 'neutral' : 'in'}
        busy={ledger.busy}
        disabled={!valid || entered <= 0 || remaining < 0 || ledger.uncertain}
        onPress={() => ledger.send({ action: 'RECEIVE', allocations }, reset)}
      />
      {allowMarkPaid && (
        <>
          <Button
            title={t('Mark paid without method')}
            secondary
            tone="neutral"
            disabled={locked}
            onPress={() => ledger.send({ action: 'MARK_PAID' }, reset)}
          />
          <Text style={styles.small}>
            {t(
              'Use only when you know the bill was paid but not how. You can assign the method later from the payment history.',
            )}
          </Text>
        </>
      )}
      {ledger.uncertain && (
        <Button
          title={t('Retry the same request')}
          busy={ledger.busy}
          onPress={() => ledger.send()}
        />
      )}
    </View>
  );
}

function SheetHeader({
  title,
  closeLabel,
  close,
  children,
}: {
  title: string;
  closeLabel: string;
  close: () => void;
  children?: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[sx.sheetHeader, { paddingTop: insets.top + 8 }]}>
      <IconButton name="close" label={closeLabel} onPress={close} />
      <Text style={[styles.heading, { flex: 1 }]} numberOfLines={1}>
        {title}
      </Text>
      {children}
    </View>
  );
}

function BillDetail({
  base,
  id,
  canCollect,
  canCorrect,
  refresh,
  close,
}: {
  base: string;
  id: string;
  canCollect: boolean;
  canCorrect: boolean;
  refresh: () => Promise<void>;
  close: () => void;
}) {
  const detail = useResource<Bill>(`${base}/bills/${id}`, 3000);
  const bill = detail.data;
  const refreshBoth = async () => {
    await Promise.all([detail.refresh(), refresh()]);
  };
  return (
    <Modal visible onRequestClose={close} animationType="slide">
      <View style={sx.sheet}>
        <SheetHeader
          title={bill ? t('Bill {0}', [bill.key.invoice_no]) : t('Loading bill…')}
          closeLabel={t('Close bill')}
          close={close}
        >
          <IconButton
            name="refresh"
            label={t('Refresh bill')}
            onPress={() => void detail.refresh()}
          />
        </SheetHeader>
        <ScrollView contentContainerStyle={sx.sheetBody}>
          <ErrorText message={detail.error} />
          {!!detail.error && bill && (
            <Text style={styles.small}>
              {t('Could not refresh. These imported bills may be stale.')}
            </Text>
          )}
          {detail.loading && <Loading />}
          {bill && (
            <>
              <View style={[styles.card, { gap: 10 }]}>
                <View style={styles.row}>
                  <Text style={styles.small}>
                    {dayLabel(bill.business_date)}
                    {bill.source_time_raw?.trim() ? ` · ${bill.source_time_raw.trim()}` : ''}
                  </Text>
                  <StatusBadge bill={bill} />
                </View>
                <AmountBlock bill={bill} />
                <ReviewNotice bill={bill} />
                <EditedNotice bill={bill} />
              </View>
              {canCollect &&
                bill.collection_eligible &&
                (bill.collection_outstanding_paise ?? 0) > 0 && (
                  <View style={[styles.card, { gap: 10 }]}>
                    <Text style={styles.heading}>{t('Record a payment')}</Text>
                    <CollectForm base={base} bill={bill} refresh={refreshBoth} allowMarkPaid />
                  </View>
                )}
              <PaymentHistory
                base={base}
                bill={bill}
                canCorrect={canCorrect}
                refresh={refreshBoth}
              />
              <BillNotes base={base} bill={bill} canWrite={canCollect} refresh={refreshBoth} />
              <BillItems bill={bill} />
              <Text style={styles.small}>
                {t(
                  'Entries are stored in Hishob only. They are not written to RadioSoft or the cashbook.',
                )}
              </Text>
            </>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

function PaymentHistory({
  base,
  bill,
  canCorrect,
  refresh,
}: {
  base: string;
  bill: Bill;
  canCorrect: boolean;
  refresh: () => Promise<void>;
}) {
  const events = [...bill.collection_events].reverse();
  return (
    <View style={[styles.card, { gap: 4 }]}>
      <Text style={styles.heading}>{t('Payment history')}</Text>
      {!events.length && (
        <Text style={styles.small}>{t('No payments recorded for this bill yet.')}</Text>
      )}
      {events.map((receipt) => (
        <PaymentRow
          key={receipt.id}
          base={base}
          bill={bill}
          receipt={receipt}
          canCorrect={canCorrect && bill.collection_eligible}
          refresh={refresh}
        />
      ))}
    </View>
  );
}

function PaymentRow({
  base,
  bill,
  receipt,
  canCorrect,
  refresh,
}: {
  base: string;
  bill: Bill;
  receipt: Bill['collection_events'][number];
  canCorrect: boolean;
  refresh: () => Promise<void>;
}) {
  const ledger = useLedger(base, bill, refresh);
  const [mode, setMode] = useState<null | 'reverse' | 'assign'>(null);
  const [reason, setReason] = useState('');
  const [method, setMethod] = useState<Method>('CASH');
  const total = receipt.allocations.reduce((sum, item) => sum + item.amount_paise, 0);
  const unspecified = receipt.allocations.some((item) => item.method === 'UNSPECIFIED');
  const first = receipt.allocations[0]?.method;
  const done = () => {
    setMode(null);
    setReason('');
  };
  return (
    <View style={[kit.listRow, { alignItems: 'flex-start' }]}>
      <View style={sx.methodIcon}>
        <Ionicons
          name={
            receipt.allocations.length > 1
              ? 'git-merge-outline'
              : first === 'CASH'
                ? 'cash-outline'
                : first === 'UPI'
                  ? 'phone-portrait-outline'
                  : first === 'CARD'
                    ? 'card-outline'
                    : 'help-circle-outline'
          }
          size={20}
          color={colors.green}
        />
      </View>
      <View style={{ flex: 1, minWidth: 180, gap: 3 }}>
        <Text style={[sx.rowTitle, receipt.reversed && sx.struck]}>
          {receipt.action === 'MARK_PAID' && unspecified
            ? t('Marked paid · method not recorded')
            : receipt.allocations
                .map((item) => `${methodLabel(item.method)} ${rupees(item.amount_paise)}`)
                .join(' + ')}
        </Text>
        <Text style={styles.small}>
          {new Date(receipt.at).toLocaleString()} · {roleLabel(receipt.actor_role)}
        </Text>
        {receipt.reversed && (
          <Text style={[kit.badge, kit.reviewBadge, { alignSelf: 'flex-start' }]}>
            {t('Reversed')}
          </Text>
        )}
        <ErrorText message={ledger.error} />
        {canCorrect && !receipt.reversed && !mode && (
          <View style={kit.wrap}>
            {unspecified && (
              <CompactButton
                title={t('Assign payment method')}
                icon="create-outline"
                onPress={() => setMode('assign')}
              />
            )}
            <CompactButton title={t('Reverse')} danger onPress={() => setMode('reverse')} />
          </View>
        )}
        {mode === 'assign' && (
          <View style={{ gap: 8 }}>
            <View style={kit.wrap}>
              {METHODS.map((choice) => (
                <CompactButton
                  key={choice}
                  title={methodLabel(choice)}
                  selected={method === choice}
                  disabled={ledger.busy}
                  onPress={() => setMethod(choice)}
                />
              ))}
            </View>
            <Field
              label={t('How was this confirmed?')}
              placeholder={t('For example: checked UPI app statement')}
              value={reason}
              maxLength={500}
              editable={!ledger.uncertain && !ledger.busy}
              onChangeText={setReason}
            />
            <View style={kit.wrap}>
              <CompactButton
                title={t('Save method')}
                selected
                disabled={reason.trim().length < 2 || ledger.busy || ledger.uncertain}
                onPress={() =>
                  ledger.send(
                    {
                      action: 'RECLASSIFY',
                      collection_id: receipt.id,
                      allocations: [{ method, amount_paise: total }],
                      reason: reason.trim(),
                    },
                    done,
                  )
                }
              />
              <CompactButton title={t('Cancel')} subtle onPress={done} />
            </View>
          </View>
        )}
        {mode === 'reverse' && (
          <View style={{ gap: 8 }}>
            <Field
              label={t('Reason for reversal')}
              value={reason}
              maxLength={500}
              editable={!ledger.uncertain && !ledger.busy}
              onChangeText={setReason}
            />
            <Text style={styles.small}>
              {t('The original entry stays in history. This is a correction, not a refund.')}
            </Text>
            <View style={kit.wrap}>
              <CompactButton
                title={t('Confirm reversal')}
                danger
                disabled={reason.trim().length < 2 || ledger.busy || ledger.uncertain}
                onPress={() =>
                  ledger.send(
                    { action: 'REVERSE', collection_id: receipt.id, reason: reason.trim() },
                    done,
                  )
                }
              />
              <CompactButton title={t('Cancel')} subtle onPress={done} />
            </View>
          </View>
        )}
        {ledger.uncertain && (
          <CompactButton title={t('Retry the same request')} onPress={() => ledger.send()} />
        )}
      </View>
      <Text style={[sx.rowAmount, receipt.reversed && sx.struck]}>{rupees(total)}</Text>
    </View>
  );
}

function BillNotes({
  base,
  bill,
  canWrite,
  refresh,
}: {
  base: string;
  bill: Bill;
  canWrite: boolean;
  refresh: () => Promise<void>;
}) {
  const ledger = useLedger(base, bill, refresh);
  const [draft, setDraft] = useState('');
  const notes = [...(bill.collection_notes ?? [])].reverse();
  if (!canWrite && !notes.length) return null;
  return (
    <View style={[styles.card, { gap: 10 }]}>
      <Text style={styles.heading}>{t('Notes')}</Text>
      {notes.map((note) => (
        <View key={note.id} style={{ gap: 2 }}>
          <Text style={{ color: colors.ink, fontSize: 15, lineHeight: 22 }}>{note.text}</Text>
          <Text style={styles.small}>{new Date(note.at).toLocaleString()}</Text>
        </View>
      ))}
      {canWrite && (
        <>
          <ErrorText message={ledger.error} />
          <Field
            label={t('Add a note')}
            placeholder={t('For example: customer will pay the balance tomorrow')}
            value={draft}
            multiline
            maxLength={500}
            editable={!ledger.uncertain && !ledger.busy}
            onChangeText={setDraft}
          />
          <CompactButton
            title={t('Save bill note')}
            disabled={draft.trim().length < 2 || ledger.busy || ledger.uncertain}
            onPress={() => ledger.send({ action: 'NOTE', note: draft.trim() }, () => setDraft(''))}
          />
          {ledger.uncertain && (
            <CompactButton title={t('Retry the same request')} onPress={() => ledger.send()} />
          )}
        </>
      )}
    </View>
  );
}

function BillItems({ bill }: { bill: Bill }) {
  const lines = bill.lines ?? [];
  return (
    <View style={[styles.card, { gap: 4 }]}>
      <Text style={styles.heading}>{t('Items on this bill')}</Text>
      <Text style={styles.small}>
        {t(
          'Item amounts are as read from RadioSoft, before bill-level discounts, rounding and exchanges.',
        )}
      </Text>
      {!lines.length && <Text style={styles.small}>{t('No item lines were imported.')}</Text>}
      {lines.map((line, index) => (
        <View key={index} style={kit.listRow}>
          <View style={{ flex: 1, minWidth: 200, gap: 3 }}>
            <Text style={sx.rowTitle}>{String(line.raw.ItemName ?? t('Item'))}</Text>
            <Text style={styles.small}>
              {t('Sold by {0} · RadioSoft code {1}', [
                line.salesperson_name || t('Unresolved'),
                line.salesperson_ref ?? t('Unresolved'),
              ])}
            </Text>
            <Text
              style={[
                styles.small,
                { color: line.worker_name ? colors.green : moneyTones.pending.ink },
              ]}
            >
              {line.worker_name
                ? t('Credited to {0}', [line.worker_name])
                : t('Not credited to staff — salesperson was not linked when this bill arrived')}
            </Text>
          </View>
          <View style={{ alignItems: 'flex-end', gap: 3 }}>
            <Text style={sx.rowAmount}>
              {line.raw.NetAmt === null || line.raw.NetAmt === undefined
                ? t('Unknown')
                : `₹${line.raw.NetAmt}`}
            </Text>
            <Text style={styles.small}>{t('Qty {0}', [line.raw.Qty ?? '—'])}</Text>
          </View>
        </View>
      ))}
      <Text style={[styles.small, { marginTop: 6 }]}>
        {t(
          'Staff credit is fixed when a bill first arrives. Changing a link later only affects new bills.',
        )}
      </Text>
    </View>
  );
}

function Links({
  base,
  directory,
  canAddWorkers,
}: {
  base: string;
  directory: ReturnType<typeof useResource<Directory>>;
  canAddWorkers: boolean;
}) {
  const { api } = useAuth();
  const quick = useAction();
  const [filter, setFilter] = useState<'needs' | 'linked' | 'unused' | 'all'>('needs');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Person | null>(null);
  const data = directory.data;
  const workers = data?.workers ?? [];
  const nameOf = (id: string | null) => workers.find((w) => w.id === id)?.name;
  const category = (p: Person) =>
    p.not_used ? 'unused' : nameOf(p.worker_id) ? 'linked' : 'needs';
  const people = data?.people ?? [];
  const counts = {
    needs: people.filter((p) => category(p) === 'needs').length,
    linked: people.filter((p) => category(p) === 'linked').length,
    unused: people.filter((p) => category(p) === 'unused').length,
    all: people.length,
  };
  const term = normalized(query);
  const rows = people
    .filter((p) => filter === 'all' || category(p) === filter)
    .filter((p) => !term || normalized(`${p.name} ${p.ref}`).includes(term));
  const counted = counts.all - counts.unused;
  const quickLink = (person: Person, workerId: string) =>
    void quick.run(async () => {
      await api(
        `${base}/salespeople/${person.id}/mapping`,
        { revision: person.revision, worker_id: workerId, not_used: false, reason: '' },
        'PUT',
      );
      await directory.refresh();
    });
  return (
    <View style={{ gap: 14 }}>
      <View style={{ gap: 4 }}>
        <Text style={styles.heading}>{t('Link RadioSoft salespeople to staff')}</Text>
        <Text style={styles.small}>
          {t(
            'RadioSoft records a salesperson on every bill line. Link each one to a Hishob worker so their sales are credited correctly.',
          )}
        </Text>
      </View>
      {data && counts.all === 0 && (
        <Notice
          tone="off"
          message={t('No salespeople yet. They appear after the shop PC reads RadioSoft.')}
        />
      )}
      {data && counts.all > 0 && (
        <View style={{ gap: 6 }}>
          <View style={styles.row}>
            <Text style={sx.rowTitle}>
              {t('{0} of {1} salespeople linked', [counts.linked, counted])}
            </Text>
            {counts.unused > 0 && (
              <Text style={styles.small}>{t('{0} marked not used', [counts.unused])}</Text>
            )}
          </View>
          <View style={sx.track}>
            <View
              style={[
                sx.fill,
                { width: `${counted ? Math.round((counts.linked / counted) * 100) : 100}%` },
              ]}
            />
          </View>
        </View>
      )}
      <SearchField
        label={t('Search salespeople')}
        placeholder={t('Name or RadioSoft code')}
        value={query}
        onChange={setQuery}
      />
      <FilterChips
        label={t('Link status')}
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'needs', label: t('Needs linking'), count: counts.needs, tone: 'pending' },
          { value: 'linked', label: t('Linked'), count: counts.linked, tone: 'in' },
          { value: 'unused', label: t('Not used'), count: counts.unused, tone: 'neutral' },
          { value: 'all', label: t('All'), count: counts.all },
        ]}
      />
      <ErrorText message={directory.error || quick.error} />
      {directory.loading && <Loading />}
      {data && rows.length === 0 && counts.all > 0 && (
        <Card>
          <Text style={styles.small}>
            {t(
              filter === 'needs' && !term
                ? 'No salespeople need linking. New source entries will appear here.'
                : 'No salespeople in this list.',
            )}
          </Text>
        </Card>
      )}
      {rows.length > 0 && (
        <View style={[styles.card, { paddingVertical: 4 }]}>
          {rows.map((person) => {
            const linked = nameOf(person.worker_id);
            const established = !!person.worker_id || !!person.not_used;
            const suggestion =
              !established && !person.not_used ? suggestWorker(person.name, workers) : null;
            return (
              <View key={person.id} style={kit.listRow}>
                <Avatar name={person.name || person.ref} />
                <View style={{ flex: 1, minWidth: 140, gap: 2 }}>
                  <Text style={sx.rowTitle}>{person.name || t('Unnamed salesperson')}</Text>
                  <Text style={styles.small}>{t('RadioSoft code {0}', [person.ref])}</Text>
                </View>
                <View
                  style={{
                    flex: 1,
                    minWidth: 140,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Ionicons
                    name={
                      linked
                        ? 'link'
                        : person.not_used
                          ? 'remove-circle-outline'
                          : 'alert-circle-outline'
                    }
                    size={18}
                    color={
                      linked
                        ? colors.green
                        : person.not_used
                          ? colors.muted
                          : person.worker_id
                            ? colors.red
                            : moneyTones.pending.ink
                    }
                  />
                  {linked ? (
                    <Text style={[sx.rowTitle, { color: colors.green }]}>{linked}</Text>
                  ) : (
                    <Text
                      style={[
                        styles.small,
                        {
                          color: person.not_used
                            ? colors.muted
                            : person.worker_id
                              ? colors.red
                              : moneyTones.pending.ink,
                        },
                      ]}
                    >
                      {person.not_used
                        ? t('Not used')
                        : person.worker_id
                          ? t('Linked worker is inactive. Choose an active worker.')
                          : suggestion
                            ? t('Suggested: {0}', [suggestion.name])
                            : t('Not linked')}
                    </Text>
                  )}
                </View>
                <View style={kit.wrap}>
                  {suggestion && (
                    <CompactButton
                      title={t('Link to {0}', [suggestion.name])}
                      selected
                      disabled={quick.busy}
                      onPress={() => quickLink(person, suggestion.id)}
                    />
                  )}
                  <CompactButton
                    title={t(established ? 'Change link' : 'Link to staff')}
                    displayTitle={suggestion ? t('Choose other') : undefined}
                    subtle={!!suggestion}
                    onPress={() => setEditing(person)}
                  />
                </View>
              </View>
            );
          })}
        </View>
      )}
      <Text style={styles.small}>
        {t(
          'Links apply to bills that arrive after you save. Bills already imported keep the staff they were credited to.',
        )}
      </Text>
      <CompactButton
        icon="refresh"
        title={t('Refresh links')}
        onPress={() => void directory.refresh()}
      />
      {editing && data && (
        <LinkEditor
          key={editing.id}
          person={editing}
          base={base}
          directory={data}
          canAddWorkers={canAddWorkers}
          close={() => setEditing(null)}
          saved={async () => {
            setEditing(null);
            await directory.refresh();
          }}
        />
      )}
    </View>
  );
}

function LinkEditor({
  person,
  base,
  directory,
  canAddWorkers,
  saved,
  close,
}: {
  person: Person;
  base: string;
  directory: Directory;
  canAddWorkers: boolean;
  saved: () => Promise<void>;
  close: () => void;
}) {
  const { api, selected } = useAuth();
  const staff = useResource<Worker[]>(`/shops/${selected!.shop_id}/workers`);
  const action = useAction();
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState(person.worker_id);
  const [reason, setReason] = useState('');
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [name, setName] = useState(person.name);
  const [created, setCreated] = useState<Worker | null>(null);
  const [revision, setRevision] = useState(person.revision);
  const [current, setCurrent] = useState(person);
  const [conflict, setConflict] = useState(false);
  const established = !!current.worker_id || !!current.not_used;
  // Sales can only be credited to Worker memberships; the server rejects managers.
  const workers = (staff.data ?? []).filter((w) => w.active && w.role === 'WORKER');
  const managersHidden = (staff.data ?? []).some((w) => w.active && w.role !== 'WORKER');
  const suggestion = suggestWorker(person.name, workers);
  const repeated = new Set(
    workers.map((w) => normalized(w.name)).filter((n, i, all) => all.indexOf(n) !== i),
  );
  const visible = workers
    .filter((w) => matchesPerson(w, query))
    .sort((a, b) =>
      a.id === suggestion?.id ? -1 : b.id === suggestion?.id ? 1 : a.name.localeCompare(b.name),
    )
    .slice(0, 50);
  const currentName =
    current.worker_id &&
    (staff.data?.find((w) => w.id === current.worker_id)?.name ?? t('Inactive worker'));
  const save = (notUsed = false, unlink = false) =>
    void action.run(async () => {
      let workerId = unlink || notUsed ? null : chosen;
      if (mode === 'new' && !notUsed && !unlink) {
        const worker =
          created ??
          (await api<Worker>(
            `/shops/${selected!.shop_id}/workers`,
            { name: name.trim(), request_id: `radiosoft:${person.id}:${person.revision}` },
            'POST',
          ));
        setCreated(worker);
        setChosen(worker.id);
        workerId = worker.id;
      }
      try {
        await api(
          `${base}/salespeople/${person.id}/mapping`,
          { revision, worker_id: workerId, not_used: notUsed, reason: reason.trim() },
          'PUT',
        );
        await saved();
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) setConflict(true);
        throw error;
      }
    });
  const needsReason = established || conflict;
  const reasonOk = !needsReason || reason.trim().length >= 2;
  return (
    <Modal visible onRequestClose={close} animationType="slide">
      <View style={sx.sheet}>
        <SheetHeader title={t('Link salesperson')} closeLabel={t('Close linking')} close={close} />
        <ScrollView contentContainerStyle={sx.sheetBody} keyboardShouldPersistTaps="handled">
          <View style={[styles.card, { flexDirection: 'row', alignItems: 'center', gap: 12 }]}>
            <Avatar name={person.name || person.ref} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.heading}>{person.name || t('Unnamed salesperson')}</Text>
              <Text style={styles.small}>{t('RadioSoft code {0}', [person.ref])}</Text>
              <Text style={[styles.small, { color: colors.ink }]}>
                {currentName
                  ? t('Currently credited to {0}', [currentName])
                  : current.not_used
                    ? t('Currently marked not used')
                    : t('Not linked yet')}
              </Text>
            </View>
          </View>
          <ErrorText message={action.error || staff.error} />
          {conflict && (
            <Notice
              tone="bad"
              message={t('This link was changed by someone else. Refresh it before saving again.')}
            >
              <CompactButton
                title={t('Refresh current link before retry')}
                onPress={() =>
                  void action.run(async () => {
                    const latest = await api<Directory>(base + '/salespeople');
                    const fresh = latest.people.find((p) => p.id === person.id);
                    if (fresh) {
                      setRevision(fresh.revision);
                      setCurrent(fresh);
                      setChosen(fresh.worker_id);
                      setConflict(false);
                    }
                  })
                }
              />
            </Notice>
          )}
          {created && (
            <Notice
              tone="ok"
              message={t(
                'Staff created: {0}. Retry linking this same profile; do not create another.',
                [created.name],
              )}
            />
          )}
          {canAddWorkers && !created && (
            <View style={kit.wrap}>
              <CompactButton
                title={t('Choose existing staff')}
                selected={mode === 'existing'}
                onPress={() => setMode('existing')}
              />
              <CompactButton
                title={t('Add new worker')}
                icon="person-add-outline"
                selected={mode === 'new'}
                onPress={() => setMode('new')}
              />
            </View>
          )}
          {mode === 'existing' && (
            <>
              <SearchField label={t('Search staff')} value={query} onChange={setQuery} />
              {staff.loading && <Loading />}
              {staff.data && visible.length === 0 && (
                <Text style={styles.small}>
                  {t('No matching workers. Check the spelling or add a new worker.')}
                </Text>
              )}
              {visible.length > 0 && (
                <View style={[styles.card, { paddingVertical: 4 }]}>
                  {visible.map((w) => {
                    const active = chosen === w.id;
                    const others = directory.people
                      .filter((p) => p.id !== person.id && p.worker_id === w.id && !p.not_used)
                      .map((p) => p.name || p.ref);
                    return (
                      <Pressable
                        key={w.id}
                        accessibilityRole="button"
                        accessibilityLabel={`${w.name} · ${w.mobile || t('Login not enabled')}`}
                        accessibilityState={{ selected: active }}
                        onPress={() => setChosen(w.id)}
                        style={({ pressed }) => [
                          kit.listRow,
                          sx.choice,
                          active && sx.choiceActive,
                          { opacity: pressed ? 0.75 : 1 },
                        ]}
                      >
                        <Ionicons
                          name={active ? 'radio-button-on' : 'radio-button-off'}
                          size={22}
                          color={active ? colors.green : colors.muted}
                        />
                        <Avatar name={w.name} />
                        <View style={{ flex: 1, minWidth: 140, gap: 2 }}>
                          <View style={kit.wrap}>
                            <Text style={sx.rowTitle}>{w.name}</Text>
                            {w.id === suggestion?.id && (
                              <Text style={[kit.badge, kit.paidBadge]}>{t('Suggested')}</Text>
                            )}
                          </View>
                          <Text style={styles.small}>
                            {w.mobile || t('Login not enabled')}
                            {repeated.has(normalized(w.name))
                              ? ` · ${t('Added {0}', [new Date(w.created_at).toLocaleDateString()])}`
                              : ''}
                          </Text>
                          {others.length > 0 && (
                            <Text style={styles.small}>
                              {t('Also credited for RadioSoft: {0}', [others.join(', ')])}
                            </Text>
                          )}
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              )}
              {managersHidden && (
                <Text style={styles.small}>
                  {t(
                    'Only staff with the Worker role can be credited with sales. Managers are not listed.',
                  )}
                </Text>
              )}
            </>
          )}
          {mode === 'new' && !created && (
            <>
              <Field label={t('Worker name')} value={name} onChangeText={setName} maxLength={100} />
              <Text style={styles.small}>
                {t('Creates a new worker in Team and links this salesperson to them.')}
              </Text>
            </>
          )}
          {needsReason && (
            <>
              <Field
                label={t('Reason for changing link')}
                value={reason}
                maxLength={500}
                onChangeText={setReason}
              />
              <Text style={styles.small}>
                {t(
                  'Needed because this salesperson already has a link. Bills already imported are not changed.',
                )}
              </Text>
            </>
          )}
          <Button
            title={t('Save link')}
            busy={action.busy}
            disabled={
              conflict ||
              !reasonOk ||
              (mode === 'new' && !created ? name.trim().length < 2 : !chosen)
            }
            onPress={() => save()}
          />
          <View style={kit.wrap}>
            <CompactButton
              title={t('Mark not used')}
              icon="remove-circle-outline"
              disabled={conflict || !reasonOk || action.busy || !!current.not_used}
              onPress={() => save(true)}
            />
            {established && (
              <CompactButton
                title={t('Remove link')}
                danger
                disabled={conflict || !reasonOk || action.busy}
                onPress={() => save(false, true)}
              />
            )}
          </View>
          <Text style={styles.small}>
            {t(
              'Use Mark not used for test, duplicate or former salesperson codes that should not be credited to anyone.',
            )}
          </Text>
        </ScrollView>
      </View>
    </Modal>
  );
}

function ToggleRow({
  title,
  description,
  value,
  onChange,
}: {
  title: string;
  description?: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <View style={sx.toggleRow}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={sx.rowTitle}>{title}</Text>
        {!!description && <Text style={styles.small}>{description}</Text>}
      </View>
      <Switch accessibilityLabel={title} value={value} onValueChange={onChange} />
    </View>
  );
}

function Connection({
  base,
  status,
  refresh,
  owner,
}: {
  base: string;
  status: Status;
  refresh: () => Promise<void>;
  owner: boolean;
}) {
  const { api } = useAuth();
  const action = useAction();
  const [setup, setSetup] = useState(!status.enabled);
  const [confirmed, setConfirmed] = useState(false);
  const [managerView, setManagerView] = useState(status.manager_view);
  const [managerMap, setManagerMap] = useState(status.manager_map);
  const [managerCollect, setManagerCollect] = useState(status.manager_collect);
  const [managerCorrect, setManagerCorrect] = useState(status.manager_correct);
  const [support, setSupport] = useState(false);
  const [revoke, setRevoke] = useState(false);
  const [pairing, setPairing] = useState<{ code: string; expires_at: string } | null>(null);
  const [now, setNow] = useState(Date.now);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const remaining = pairing
    ? Math.max(0, Math.ceil((Date.parse(pairing.expires_at) - now) / 1000))
    : 0;
  const health = status.health;
  const scope = status.scope;
  return (
    <View style={{ gap: 14 }}>
      <ErrorText message={action.error} />
      <View style={[styles.card, { gap: 4 }]}>
        <View style={styles.row}>
          <Text style={styles.heading}>{t('Shop PC connector')}</Text>
          <CompactButton
            icon="refresh"
            title={t('Refresh connection')}
            onPress={() => void refresh()}
          />
        </View>
        <InfoRow
          label={t('Status')}
          value={connectionLabel(status.connection)}
          tone={
            status.connection === 'CONNECTED'
              ? 'ok'
              : status.connection === 'OFFLINE'
                ? 'bad'
                : 'warn'
          }
        />
        <InfoRow
          label={t('Last read from RadioSoft')}
          value={stamp(health?.last_successful_source_read)}
        />
        <InfoRow label={t('Last contact from shop PC')} value={stamp(status.last_contact)} />
        <InfoRow label={t('Last upload to Hishob')} value={stamp(status.last_successful_sync)} />
        <InfoRow
          label={t('Waiting to upload')}
          value={String(health?.pending_observations ?? t('Unknown'))}
        />
        <InfoRow
          label={t('RadioSoft read status')}
          value={health?.status ?? t('Not read yet')}
          tone={health?.status && health.status !== 'OK' ? 'bad' : undefined}
        />
        {!!health?.source_error && (
          <InfoRow label={t('PC source error')} value={health.source_error} tone="bad" />
        )}
        <InfoRow label={t('Connector version')} value={health?.connector_version ?? t('Unknown')} />
      </View>
      {owner && (
        <View style={[styles.card, { gap: 10 }]}>
          <View style={styles.row}>
            <View style={{ flex: 1, minWidth: 200, gap: 2 }}>
              <Text style={styles.heading}>
                {status.enabled ? t('Setup and manager permissions') : t('Confirm RadioSoft setup')}
              </Text>
              <Text style={styles.small}>
                {status.enabled
                  ? t('Setup is confirmed. You can change what managers may do at any time.')
                  : t('Check these details match the shop PC before bills are imported.')}
              </Text>
            </View>
            {status.enabled && (
              <CompactButton
                title={t('Review setup and manager permissions')}
                displayTitle={setup ? t('Close') : t('Review')}
                expanded={setup}
                onPress={() => setSetup(!setup)}
              />
            )}
          </View>
          {setup && (
            <>
              <InfoRow label={t('Tracking starts')} value={scope.tracking_from} />
              <InfoRow
                label={t('Capture window')}
                value={t('{0} to {1} (end date not included)', [
                  scope.capture_from,
                  scope.capture_until,
                ])}
              />
              <InfoRow label={t('Firm codes')} value={scope.firm_codes.join(', ')} />
              <InfoRow label={t('Invoice types')} value={scope.invoice_types.join(', ')} />
              <Text style={[sx.groupLabel, { marginTop: 8 }]}>{t('What managers can do')}</Text>
              <ToggleRow
                title={t('View bills and payments')}
                value={managerView}
                onChange={(value) => setManagerView(value || managerCollect || managerCorrect)}
              />
              <ToggleRow
                title={t('Link salespeople to staff')}
                value={managerMap}
                onChange={setManagerMap}
              />
              <ToggleRow
                title={t('Record payments')}
                description={t('Also allows viewing bills.')}
                value={managerCollect}
                onChange={(value) => {
                  setManagerCollect(value);
                  if (value) setManagerView(true);
                  else setManagerCorrect(false);
                }}
              />
              <ToggleRow
                title={t('Reverse or correct payments')}
                description={t('Also allows recording payments.')}
                value={managerCorrect}
                onChange={(value) => {
                  setManagerCorrect(value);
                  if (value) {
                    setManagerCollect(true);
                    setManagerView(true);
                  }
                }}
              />
              <View
                style={[
                  sx.toggleRow,
                  { backgroundColor: colors.background, paddingHorizontal: 12, borderRadius: 12 },
                ]}
              >
                <Text style={[sx.rowTitle, { flex: 1 }]}>
                  {t('I confirm this is the right shop PC, RadioSoft database and tracking date.')}
                </Text>
                <Switch
                  accessibilityLabel={t('Confirm source scope and tracking date')}
                  value={confirmed}
                  onValueChange={setConfirmed}
                />
              </View>
              <Text style={styles.small}>
                {t('These entries stay in Hishob; nothing is sent to RadioSoft or the cashbook.')}
              </Text>
              <Button
                title={t(status.enabled ? 'Save setup' : 'Confirm setup')}
                disabled={!confirmed}
                busy={action.busy}
                onPress={() =>
                  void action.run(async () => {
                    await api(
                      base + '/setup',
                      {
                        scope,
                        confirm_source_and_scope: true,
                        manager_view: managerView,
                        manager_map: managerMap,
                        manager_collect: managerCollect,
                        manager_correct: managerCorrect,
                      },
                      'POST',
                    );
                    await refresh();
                    setConfirmed(false);
                    setSetup(false);
                  })
                }
              />
            </>
          )}
        </View>
      )}
      {owner && (
        <View style={[styles.card, { gap: 10 }]}>
          <View style={styles.row}>
            <Text style={styles.heading}>{t('Pair the shop PC')}</Text>
            {status.paired && <Text style={[kit.badge, kit.paidBadge]}>{t('Paired')}</Text>}
          </View>
          <Text style={styles.small}>
            {status.paired
              ? t(
                  'This shop PC is already paired. Create a new code only to replace the PC or to reconnect after revoking.',
                )
              : t(
                  'Create a code here, then enter it in the Hishob connector on the shop PC within five minutes.',
                )}
          </Text>
          {pairing && (
            <View style={sx.codeBox}>
              {remaining > 0 ? (
                <>
                  <Text selectable accessibilityLabel={t('Pairing code')} style={sx.code}>
                    {pairing.code.replace(/^(\d{4})(\d{4})$/, '$1 $2')}
                  </Text>
                  <Text style={[styles.small, { textAlign: 'center' }]}>
                    {t('Enter this code on your shop PC.')}
                  </Text>
                  <View style={[kit.wrap, { justifyContent: 'center' }]}>
                    <Text style={[kit.badge, kit.dueBadge]}>
                      {t('Valid for {0}:{1}', [
                        Math.floor(remaining / 60),
                        String(remaining % 60).padStart(2, '0'),
                      ])}
                    </Text>
                    <CompactButton
                      icon={copied ? 'checkmark' : 'copy-outline'}
                      title={t(copied ? 'Copied' : 'Copy code')}
                      onPress={() =>
                        void action.run(async () => {
                          await Clipboard.setStringAsync(pairing.code);
                          setCopied(true);
                        })
                      }
                    />
                  </View>
                </>
              ) : (
                <Text style={styles.small}>
                  {t('Code expired. Create a replacement below, then enter it on the PC.')}
                </Text>
              )}
            </View>
          )}
          <Button
            title={t(
              pairing
                ? 'Create replacement pairing code'
                : status.paired
                  ? 'Create code to re-pair'
                  : 'Create pairing code',
            )}
            secondary={status.paired && !pairing}
            disabled={!status.enabled}
            busy={action.busy}
            onPress={() =>
              void action.run(async () => {
                const result = await api<{ code: string; expires_at: string }>(
                  base + '/pairing',
                  {},
                  'POST',
                );
                setPairing(result);
                setNow(Date.now());
                setCopied(false);
              })
            }
          />
          {!status.enabled && (
            <Text style={styles.small}>{t('Confirm setup above before pairing.')}</Text>
          )}
          <Text style={styles.small}>
            {t(
              'Eight-digit codes require Windows connector 0.2.0 or later. Already paired PCs do not need to pair again.',
            )}
          </Text>
        </View>
      )}
      {owner && (status.enabled || status.paired) && (
        <View style={[styles.card, { gap: 10, borderColor: '#F0D4D4' }]}>
          <Text style={[styles.heading, { color: colors.red }]}>{t('Stop the connector')}</Text>
          <Text style={styles.small}>
            {t(
              'Revoke this PC connection? Imports will stop. Queued bills and history are preserved; pairing is required to reconnect.',
            )}
          </Text>
          {!revoke ? (
            <CompactButton
              title={t('Stop and revoke connector')}
              danger
              onPress={() => setRevoke(true)}
            />
          ) : (
            <View style={kit.wrap}>
              <CompactButton
                title={t('Confirm revoke')}
                danger
                disabled={action.busy}
                onPress={() =>
                  void action.run(async () => {
                    await api(base + '/revoke', {}, 'POST');
                    setPairing(null);
                    setRevoke(false);
                    await refresh();
                  })
                }
              />
              <CompactButton title={t('Cancel')} subtle onPress={() => setRevoke(false)} />
            </View>
          )}
        </View>
      )}
      {owner && (
        <View style={{ gap: 10 }}>
          <CompactButton
            title={t('Technical details for Hishob support')}
            icon="code-slash-outline"
            subtle
            expanded={support}
            onPress={() => setSupport(!support)}
          />
          {support && (
            <View style={[styles.card, { gap: 4 }]}>
              <InfoRow label={t('Source ID')} value={scope.source_id} />
              <InfoRow label={t('Database generation')} value={scope.generation} />
              <InfoRow label={t('RadioSoft database')} value={scope.database} />
              <Text selectable style={sx.mono}>
                {JSON.stringify(
                  {
                    version: 2,
                    ...scope,
                    synthetic_only: false,
                    next_action: 'SEND_REAL_REVIEW_OBSERVATIONS',
                  },
                  null,
                  2,
                )}
              </Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
}

function SalesReport({
  base,
  timezone,
  workerNames,
  mine = false,
}: {
  base: string;
  timezone: string;
  workerNames: Map<string, string>;
  mine?: boolean;
}) {
  const today = shopDate(timezone);
  const [preset, setPreset] = useState<'today' | 'week' | 'month' | 'custom'>('today');
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [open, setOpen] = useState<string | null>(null);
  const start =
    preset === 'today'
      ? today
      : preset === 'week'
        ? shiftDate(today, -6)
        : preset === 'month'
          ? today.slice(0, 8) + '01'
          : from;
  const last = preset === 'custom' ? to : today;
  const days =
    DAY.test(start) && DAY.test(last)
      ? Math.round((Date.parse(last + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86400000)
      : -1;
  const valid = days >= 0 && days <= 30;
  const report = useResource<Report>(
    `${base}/worker-sales?start=${start}&end=${valid ? shiftDate(last, 1) : ''}`,
    30000,
    valid,
  );
  const groups = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        name: string;
        linked: boolean;
        paise: number;
        items: Report['rows'];
        bills: Set<string>;
      }
    >();
    for (const row of report.data?.rows ?? []) {
      const key = row.worker_id ?? `ref:${row.salesperson_ref ?? ''}`;
      const group = map.get(key) ?? {
        key,
        name:
          (row.worker_id &&
            (report.data?.worker_names?.[row.worker_id] || workerNames.get(row.worker_id))) ||
          row.salesperson_name ||
          t('Unresolved'),
        linked: !!row.worker_id,
        paise: 0,
        items: [],
        bills: new Set<string>(),
      };
      group.paise += textToPaise(row.source_item_net);
      group.items.push(row);
      group.bills.add(row.bill_id);
      map.set(key, group);
    }
    return [...map.values()].sort((a, b) => b.paise - a.paise);
  }, [report.data, workerNames]);
  const total = groups.reduce((sum, g) => sum + g.paise, 0);
  const unlinked = groups.filter((g) => !g.linked).reduce((sum, g) => sum + g.paise, 0);
  const items = groups.reduce((sum, g) => sum + g.items.length, 0);
  const bills = new Set((report.data?.rows ?? []).map((row) => row.bill_id)).size;
  return (
    <View style={{ gap: 14 }}>
      {!mine && (
        <View style={{ gap: 4 }}>
          <Text style={styles.heading}>{t('Sales by staff')}</Text>
          <Text style={styles.small}>
            {t(
              'Item amounts from RadioSoft bills, grouped by the staff credited when each bill arrived.',
            )}
          </Text>
        </View>
      )}
      <View style={kit.wrap}>
        {(
          [
            ['today', t('Today')],
            ['week', t('Last 7 days')],
            ['month', t('This month')],
            ['custom', t('Custom range')],
          ] as const
        ).map(([key, label]) => (
          <CompactButton
            key={key}
            title={label}
            selected={preset === key}
            onPress={() => setPreset(key)}
          />
        ))}
      </View>
      {preset === 'custom' && (
        <View style={sx.toolbar}>
          <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: 220 }}>
            <CounterField
              label={t('From')}
              placeholder="YYYY-MM-DD"
              maxLength={10}
              value={from}
              onChangeText={setFrom}
            />
          </View>
          <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: 220 }}>
            <CounterField
              label={t('To')}
              placeholder="YYYY-MM-DD"
              maxLength={10}
              value={to}
              onChangeText={setTo}
            />
          </View>
        </View>
      )}
      {!valid && <ErrorText message={t('Choose a valid date range of up to 31 days.')} />}
      <ErrorText message={report.error} />
      {report.loading && <Loading />}
      {report.data && (
        <>
          <View style={kit.totals}>
            {(
              [
                [t('Item sales'), rupees(total), moneyTones.in.ink],
                [t('Items'), String(items), colors.ink],
                [t('Bills'), String(bills), colors.ink],
                ...(!mine
                  ? [[t('Not credited to staff'), rupees(unlinked), moneyTones.pending.ink]]
                  : []),
              ] as [string, string, string][]
            ).map(([title, value, color]) => (
              <View key={title} style={kit.totalCell}>
                <Text style={styles.small}>{title}</Text>
                <Text style={[kit.totalAmount, { color }]}>{value}</Text>
              </View>
            ))}
          </View>
          {groups.length === 0 ? (
            <Card>
              <Text style={styles.small}>{t('No attributed items in this period.')}</Text>
            </Card>
          ) : (
            <View style={[styles.card, { paddingVertical: 4 }]}>
              {groups.map((group) => {
                const expanded = mine || open === group.key;
                return (
                  <View key={group.key}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${group.name} · ${rupees(group.paise)}`}
                      accessibilityState={{ expanded }}
                      disabled={mine}
                      onPress={() => setOpen(expanded ? null : group.key)}
                      style={kit.listRow}
                    >
                      <Avatar name={group.name} />
                      <View style={{ flex: 1, minWidth: 140, gap: 2 }}>
                        <View style={kit.wrap}>
                          <Text style={sx.rowTitle}>{group.name}</Text>
                          {!group.linked && (
                            <Text style={[kit.badge, kit.dueBadge]}>{t('Not linked')}</Text>
                          )}
                        </View>
                        <Text style={styles.small}>
                          {t('{0} items · {1} bills', [group.items.length, group.bills.size])}
                        </Text>
                      </View>
                      <Text style={sx.rowAmount}>{rupees(group.paise)}</Text>
                      {!mine && (
                        <Ionicons
                          name={expanded ? 'chevron-up' : 'chevron-down'}
                          size={18}
                          color={colors.muted}
                        />
                      )}
                    </Pressable>
                    {expanded &&
                      group.items.map((row) => (
                        <View key={`${row.bill_id}:${row.line_index}`} style={sx.subRow}>
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text style={{ color: colors.ink, fontSize: 14 }}>
                              {row.item || t('Item')}
                            </Text>
                            <Text style={styles.small}>
                              {dayLabel(row.business_date)} · {t('Qty {0}', [row.quantity ?? '—'])}
                            </Text>
                          </View>
                          <Text style={{ color: colors.ink, fontSize: 14, fontWeight: '600' }}>
                            {row.source_item_net === null
                              ? t('Unknown')
                              : `₹${row.source_item_net}`}
                          </Text>
                        </View>
                      ))}
                  </View>
                );
              })}
            </View>
          )}
          <Text style={styles.small}>
            {t(
              'Item observations only, not exact worker net sales. Discounts, rounding and exchanges remain unallocated.',
            )}
          </Text>
        </>
      )}
    </View>
  );
}

const sx = StyleSheet.create({
  entryCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 16,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 18,
  },
  entryIcon: {
    backgroundColor: colors.mint,
    width: 46,
    height: 46,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusStrip: {
    flexDirection: 'row',
    gap: 10,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.white,
  },
  statusTitle: { fontSize: 14, fontWeight: '700', color: colors.ink },
  toolbar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 12 },
  stepRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
  },
  stepTitle: { fontSize: 15, fontWeight: '600', color: colors.ink },
  sheet: { flex: 1, backgroundColor: colors.background },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingBottom: 10,
    backgroundColor: colors.white,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  sheetBody: { padding: 16, gap: 14, width: '100%', maxWidth: 760, alignSelf: 'center' },
  methodIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: colors.mint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTitle: { fontSize: 15, fontWeight: '600', color: colors.ink },
  rowAmount: { fontSize: 16, fontWeight: '700', color: colors.ink },
  struck: { textDecorationLine: 'line-through', color: colors.muted },
  subRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
    paddingLeft: 58,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  track: { height: 8, borderRadius: 4, backgroundColor: colors.line, overflow: 'hidden' },
  fill: { height: 8, borderRadius: 4, backgroundColor: colors.green },
  choice: { paddingHorizontal: 8, borderRadius: 12, borderWidth: 1.5, borderColor: 'transparent' },
  choiceActive: { borderColor: colors.green, backgroundColor: '#F6FAF7' },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  groupLabel: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1,
    color: colors.muted,
    textTransform: 'uppercase',
  },
  codeBox: { gap: 10, padding: 16, borderRadius: 14, backgroundColor: colors.background },
  code: {
    fontSize: 40,
    fontWeight: '700',
    letterSpacing: 4,
    textAlign: 'center',
    color: colors.ink,
    fontVariant: ['tabular-nums'],
  },
  mono: {
    fontFamily: 'monospace',
    fontSize: 12,
    color: colors.ink,
    backgroundColor: colors.background,
    padding: 10,
    borderRadius: 10,
  },
});
