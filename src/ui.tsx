import Feather from '@expo/vector-icons/Feather';
import type { ReactNode } from 'react';
import {
  ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View,
  type TextInputProps,
} from 'react-native';

export const colors = {
  canvas: '#F6F4EB', paper: '#FFFFFF', ink: '#202D26', muted: '#54635B', line: '#DBE2D8',
  green: '#20483D', paleGreen: '#E6EEE1', gold: '#DCEFAD', clay: '#853C2B', paleClay: '#F7E8DD',
};

export type IconName = keyof typeof Feather.glyphMap;

export function Icon({ name, size = 21, color = colors.green }: { name: IconName; size?: number; color?: string }) {
  return <Feather name={name} size={size} color={color} accessible={false} aria-hidden />;
}

export function Button({
  title, onPress, icon, busy, secondary, disabled,
}: { title: string; onPress: () => void; icon?: IconName; busy?: boolean; secondary?: boolean; disabled?: boolean }) {
  const tone = secondary ? colors.green : '#FFFFFF';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled || !!busy, busy: !!busy }}
      disabled={busy || disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button, secondary && styles.secondary, (pressed || disabled) && styles.dimmed,
      ]}
    >
      {busy ? <ActivityIndicator color={tone} /> : icon ? <Icon name={icon} size={18} color={tone} /> : null}
      <Text style={[styles.buttonLabel, { color: tone }]}>{title}</Text>
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.muted}
        style={[styles.input, props.multiline && styles.multiline]}
        {...props}
      />
    </View>
  );
}

export function Card({ children }: { children: ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

export function Notice({ message, error = false }: { message: string; error?: boolean }) {
  return (
    <View accessibilityLiveRegion={error ? 'assertive' : 'polite'} style={[styles.notice, error && styles.errorNotice]}>
      <Icon name={error ? 'alert-circle' : 'info'} size={19} color={error ? colors.clay : colors.green} />
      <Text style={[styles.noticeText, error && { color: colors.clay }]}>{message}</Text>
    </View>
  );
}

export function Empty({ title, body, icon }: { title: string; body: string; icon: IconName }) {
  return (
    <Card>
      <View style={styles.empty}>
        <View style={styles.iconWell}><Icon name={icon} size={23} /></View>
        <Text style={styles.cardTitle}>{title}</Text>
        <Text style={styles.paragraph}>{body}</Text>
      </View>
    </Card>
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
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { paddingHorizontal: 22, paddingVertical: 20, paddingBottom: 32, gap: 18, width: '100%', maxWidth: 620, alignSelf: 'center' },
  stack: { gap: 12 },
  row: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  grow: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  display: { fontSize: 36, fontWeight: '800', letterSpacing: -1.4, color: colors.ink },
  sectionTitle: { fontSize: 20, fontWeight: '800', letterSpacing: -0.4, color: colors.ink },
  cardTitle: { fontSize: 17, fontWeight: '700', color: colors.ink },
  paragraph: { fontSize: 15, lineHeight: 22, color: colors.muted },
  label: { fontSize: 14, lineHeight: 20, fontWeight: '700', color: colors.ink },
  small: { fontSize: 13, color: colors.muted, lineHeight: 18 },
  card: { gap: 12, padding: 17, borderWidth: 1, borderColor: colors.line, borderRadius: 19, backgroundColor: colors.paper },
  empty: { gap: 8, alignItems: 'flex-start' },
  iconWell: { width: 45, height: 45, borderRadius: 14, flexShrink: 0, backgroundColor: colors.paleGreen, justifyContent: 'center', alignItems: 'center' },
  button: { minHeight: 51, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 13, backgroundColor: colors.green,
    alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 9 },
  buttonLabel: { fontSize: 15, fontWeight: '700', textAlign: 'center', flexShrink: 1 },
  secondary: { backgroundColor: colors.paleGreen },
  dimmed: { opacity: 0.68 },
  field: { gap: 6 },
  input: { minHeight: 48, borderWidth: 1, borderColor: colors.line, borderRadius: 11, backgroundColor: colors.paper,
    paddingHorizontal: 13, paddingVertical: 10, fontSize: 16, color: colors.ink },
  multiline: { minHeight: 90, textAlignVertical: 'top' },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderRadius: 13,
    padding: 12, backgroundColor: colors.paleGreen },
  errorNotice: { backgroundColor: colors.paleClay },
  noticeText: { flex: 1, color: colors.green, fontSize: 14, lineHeight: 20 },
  screenHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  screenHeaderTitle: { flex: 1, fontSize: 17, fontWeight: '700', color: colors.ink },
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
            accessibilityState={{ checked: option.value === selected, disabled }} disabled={disabled}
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
  option: { borderColor: colors.line, borderWidth: 1, borderRadius: 13, padding: 11, minHeight: 44 },
  selected: { backgroundColor: colors.paleGreen, borderColor: colors.green },
});
