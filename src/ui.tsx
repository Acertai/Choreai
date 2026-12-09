import Feather from '@expo/vector-icons/Feather';
import { useState, type ReactNode } from 'react';
import {
  ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View,
  type TextInputProps,
} from 'react-native';

export const colors = {
  page: '#F3F5F5', surface: '#FFFFFF', neutralSurface: '#EBEEEE', textPrimary: '#172321',
  textSecondary: '#465551', separator: '#D8DFDC', fieldBorder: '#657B73',
  accent: '#20483D', onAccent: '#FFFFFF', selectedSurface: '#E7F0EC',
  controlBorder: '#82998F', dockText: '#DCE8E3', dockSurface: '#1B2926', schedule: '#20483D', onSchedule: '#FFFFFF',
  reviewText: '#20483D', reviewSurface: '#E7F0EC',
  danger: '#9D282C', dangerSurface: '#FCEBEC', scrim: 'rgba(20,31,27,0.28)',
};

export type IconName = keyof typeof Feather.glyphMap;

export function Icon({ name, size = 21, color = colors.textSecondary }: { name: IconName; size?: number; color?: string }) {
  return <Feather name={name} size={size} color={color} accessible={false} aria-hidden />;
}

export function Button({
  title, accessibilityLabel, onPress, icon, trailingIcon, busy, secondary, quiet, disabled,
}: {
  title: string; accessibilityLabel?: string; onPress: () => void; icon?: IconName; trailingIcon?: IconName;
  busy?: boolean; secondary?: boolean; quiet?: boolean; disabled?: boolean;
}) {
  const tone = quiet ? colors.accent : secondary ? colors.textPrimary : colors.onAccent;
  return (
    <Pressable
      testID={quiet ? 'action-quiet' : secondary ? 'action-secondary' : 'action-primary'}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled || !!busy, busy: !!busy }}
      disabled={busy || disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button, secondary && styles.secondary, quiet && styles.quiet, pressed && styles.pressed, disabled && styles.dimmed,
      ]}
    >
      {busy ? <ActivityIndicator color={tone} /> : icon ? <Icon name={icon} size={18} color={tone} /> : null}
      <Text style={[styles.buttonLabel, { color: tone }]}>{title}</Text>
      {trailingIcon && <Icon name={trailingIcon} size={15} color={colors.accent} />}
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.textSecondary}
        style={[styles.input, props.multiline && styles.multiline]}
        {...props}
      />
    </View>
  );
}

export function Card({ children, compact = false }: { children: ReactNode; compact?: boolean }) {
  return <View style={[styles.card, compact && styles.compactCard]}>{children}</View>;
}

export function Notice({ message, error = false }: { message: string; error?: boolean }) {
  return (
    <View accessibilityLiveRegion={error ? 'assertive' : 'polite'} style={[styles.notice, error && styles.errorNotice]}>
      <Icon name={error ? 'alert-circle' : 'info'} size={19} color={error ? colors.danger : colors.accent} />
      <Text style={[styles.noticeText, error && { color: colors.danger }]}>{message}</Text>
    </View>
  );
}

export function Disclosure({ title, children, compact = false }: { title: string; children: ReactNode; compact?: boolean }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <View>
      <Pressable accessibilityRole="button" aria-expanded={expanded} onPress={() => setExpanded((value) => !value)}
        style={({ pressed }) => [styles.row, styles.disclosure, pressed && styles.dimmed]}>
        <Text style={[styles.cardTitle, styles.grow]}>{title}</Text>
        <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={20} color={colors.textSecondary} />
      </Pressable>
      <View style={expanded ? [styles.disclosureContent, compact && styles.compactDisclosureContent] : styles.hidden}
        accessibilityElementsHidden={!expanded} importantForAccessibility={expanded ? 'auto' : 'no-hide-descendants'}>
        {children}
      </View>
    </View>
  );
}

export function ScreenHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <View style={styles.screenHeader}>
      <Pressable accessibilityRole="button" accessibilityLabel="Go back" onPress={onBack} style={styles.iconWell}>
        <Icon name="chevron-left" />
      </Pressable>
      <Text accessibilityRole="header" style={styles.screenHeaderTitle}>{title}</Text>
    </View>
  );
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.page },
  content: { paddingHorizontal: 18, paddingVertical: 24, paddingBottom: 28, gap: 24, width: '100%', maxWidth: 430, alignSelf: 'center' },
  stack: { gap: 12 },
  row: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  grow: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  display: { fontSize: 30, lineHeight: 37, letterSpacing: -0.8, fontWeight: '700', color: colors.textPrimary },
  sectionTitle: { fontSize: 18, lineHeight: 24, fontWeight: '600', color: colors.textPrimary },
  cardTitle: { fontSize: 15, lineHeight: 20, fontWeight: '600', color: colors.textPrimary },
  paragraph: { fontSize: 15, lineHeight: 22, color: colors.textSecondary },
  label: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: colors.textPrimary },
  small: { fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
  card: { gap: 12, padding: 16, borderWidth: 1, borderColor: colors.separator, borderRadius: 16, backgroundColor: colors.surface },
  compactCard: { paddingHorizontal: 14, paddingVertical: 4 },
  disclosure: { minHeight: 44 },
  disclosureContent: { gap: 12, paddingVertical: 8 },
  compactDisclosureContent: { gap: 8, paddingTop: 0, paddingBottom: 4 },
  hidden: { display: 'none' },
  iconWell: { width: 45, height: 45, borderRadius: 8, flexShrink: 0, backgroundColor: colors.neutralSurface, justifyContent: 'center', alignItems: 'center' },
  button: { minHeight: 44, paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, backgroundColor: colors.accent,
    alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 9 },
  buttonLabel: { fontSize: 15, fontWeight: '600', textAlign: 'center', flexShrink: 1 },
  secondary: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.controlBorder },
  quiet: { backgroundColor: 'transparent', borderWidth: 0 },
  pressed: { opacity: 0.88 },
  dimmed: { opacity: 0.68 },
  field: { gap: 6 },
  input: { minHeight: 44, borderWidth: 1, borderColor: colors.fieldBorder, borderRadius: 8, backgroundColor: colors.surface,
    paddingHorizontal: 13, paddingVertical: 10, fontSize: 16, color: colors.textPrimary },
  multiline: { minHeight: 90, textAlignVertical: 'top' },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderRadius: 13,
    padding: 12, backgroundColor: colors.neutralSurface },
  errorNotice: { backgroundColor: colors.dangerSurface },
  noticeText: { flex: 1, color: colors.textPrimary, fontSize: 14, lineHeight: 20 },
  screenHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  screenHeaderTitle: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: '600', color: colors.textPrimary },
});

export function Choices<T extends string | number | null>({ label, options, selected, onChange, disabled = false, prefix = label }: {
  label: string; options: { value: T; label: string }[]; selected: T; onChange: (value: T) => void;
  disabled?: boolean; prefix?: string;
}) {
  return (
    <View style={styles.stack}>
      <Text style={styles.label}>{label}</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} style={choiceStyles.options}>
        {options.map(option => (
          <Pressable key={String(option.value)} accessibilityRole="radio" accessibilityLabel={`${prefix} ${option.label}`.trim()}
            aria-checked={option.value === selected} accessibilityState={{ disabled }} disabled={disabled}
            onPress={() => onChange(option.value)} style={[choiceStyles.option, option.value === selected && choiceStyles.selected]}>
            <Text style={styles.label}>{option.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const choiceStyles = StyleSheet.create({
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  option: { borderColor: colors.separator, borderWidth: 1, borderRadius: 8, padding: 10, minHeight: 44 },
  selected: { backgroundColor: colors.selectedSurface, borderColor: colors.accent },
});
