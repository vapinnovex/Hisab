// Visual building blocks shared by the synthetic and live RadioSoft screens, so both read as one product.
import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import { Pressable, StyleSheet, Text, TextInput, TextInputProps, View } from 'react-native';
import { colors, styles } from '../components/ui';

export function CounterField({
  label,
  searchIcon = false,
  trailing,
  ...props
}: TextInputProps & { label: string; searchIcon?: boolean; trailing?: React.ReactNode }) {
  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <View style={[searchIcon && kit.searchField, !!trailing && kit.amountInput]}>
        {searchIcon && <Ionicons name="search-outline" size={20} color={colors.muted} />}
        <TextInput
          {...props}
          accessibilityLabel={label}
          style={[
            styles.input,
            searchIcon && kit.searchInput,
            !!trailing && { flex: 1, minWidth: 0, borderWidth: 0, paddingVertical: 11 },
          ]}
          placeholderTextColor="#8D9A94"
        />
        {trailing}
      </View>
    </View>
  );
}

export function CompactButton({
  title,
  onPress,
  disabled = false,
  expanded,
  selected,
  subtle = false,
  danger = false,
  displayTitle,
  icon,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  expanded?: boolean;
  selected?: boolean;
  subtle?: boolean;
  danger?: boolean;
  displayTitle?: string;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
}) {
  const ink = selected ? colors.white : danger ? colors.red : colors.green;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled, selected, ...(expanded === undefined ? {} : { expanded }) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        kit.compactButton,
        subtle && { backgroundColor: 'transparent', paddingHorizontal: 6, paddingVertical: 4 },
        danger && !subtle && { backgroundColor: '#FAEAEA' },
        selected && kit.selectedButton,
        { opacity: disabled ? 0.45 : pressed ? 0.7 : 1 },
      ]}
    >
      {icon && <Ionicons name={icon} size={16} color={ink} />}
      <Text style={[kit.buttonText, { color: ink }]}>{displayTitle || title}</Text>
    </Pressable>
  );
}

export type Tone = 'ok' | 'warn' | 'bad' | 'off';
export const toneColor: Record<Tone, string> = {
  ok: colors.green,
  warn: colors.gold,
  bad: colors.red,
  off: colors.muted,
};

/** A tinted one-line message with an optional action, for things that need attention. */
export function Notice({
  tone = 'warn',
  title,
  message,
  children,
}: {
  tone?: Tone;
  title?: string;
  message: string;
  children?: React.ReactNode;
}) {
  const palette = {
    ok: { bg: colors.mint, ink: colors.green, icon: 'checkmark-circle' as const },
    warn: { bg: colors.paleGold, ink: '#795611', icon: 'alert-circle' as const },
    bad: { bg: '#FAEAEA', ink: colors.red, icon: 'warning' as const },
    off: { bg: '#EDF0EE', ink: '#53615A', icon: 'information-circle' as const },
  }[tone];
  return (
    <View style={[kit.notice, { backgroundColor: palette.bg }]}>
      <Ionicons name={palette.icon} size={20} color={palette.ink} />
      <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
        {!!title && <Text style={[kit.noticeTitle, { color: palette.ink }]}>{title}</Text>}
        <Text style={[styles.small, { color: palette.ink }]}>{message}</Text>
      </View>
      {children}
    </View>
  );
}

/** Label/value row; the whole row is one accessible statement such as "Status: Connected". */
export function InfoRow({ label, value, tone }: { label: string; value: string; tone?: Tone }) {
  return (
    <View accessible accessibilityLabel={`${label}: ${value}`} style={kit.infoRow}>
      <Text style={[styles.small, { flexShrink: 0 }]}>{label}</Text>
      <Text
        selectable
        style={[kit.infoValue, tone && tone !== 'off' && { color: toneColor[tone] }]}
      >
        {value}
      </Text>
    </View>
  );
}

export const kit = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  amountInput: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 12,
    backgroundColor: colors.white,
    paddingRight: 8,
  },
  searchField: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.white,
    paddingLeft: 14,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    paddingLeft: 0,
  },
  compactButton: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    justifyContent: 'center',
    alignSelf: 'flex-start',
    borderRadius: 10,
    backgroundColor: colors.mint,
  },
  selectedButton: { backgroundColor: colors.green },
  buttonText: { fontSize: 13, fontWeight: '600', color: colors.green },
  totals: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    backgroundColor: colors.mint,
    borderRadius: 14,
    padding: 14,
    gap: 14,
  },
  totalCell: { flexGrow: 1, flexBasis: '40%', gap: 6 },
  totalAmount: { fontSize: 22, fontWeight: '700', color: colors.ink },
  billGrid: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: 12 },
  billCard: { padding: 14, gap: 8, borderRadius: 18 },
  amounts: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 6,
  },
  balance: { fontSize: 28, fontWeight: '700', letterSpacing: -0.6, color: colors.ink },
  badge: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '600',
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 8,
    overflow: 'hidden',
  },
  paidBadge: { backgroundColor: colors.mint, color: colors.green },
  dueBadge: { backgroundColor: colors.paleGold, color: '#795611' },
  reviewBadge: { backgroundColor: '#FAEAEA', color: colors.red },
  neutralBadge: { backgroundColor: '#EDF0EE', color: '#53615A' },
  details: {
    gap: 12,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingTop: 16,
    marginTop: 4,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  notice: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10,
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  noticeTitle: { fontSize: 14, fontWeight: '700' },
  infoRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  infoValue: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.ink,
    flexShrink: 1,
    textAlign: 'right',
  },
  listRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
});
