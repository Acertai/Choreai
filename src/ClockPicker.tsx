import { useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Choices, colors, Field, styles } from './ui';

const ticks = Array.from({ length: 12 }, (_, index) => index);
const pad = (value: number) => String(value).padStart(2, '0');

export function clockTime(value: string) {
  const [hour, minute] = value.split(':').map(Number);
  return `${hour % 12 || 12}:${pad(minute)} ${hour < 12 ? 'AM' : 'PM'}`;
}

export function ClockPicker({ title, buttonTitle, value, disabled, onChange }: {
  title: string; buttonTitle?: string; value: string; disabled?: boolean; onChange: (time: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  const [step, setStep] = useState<'hour' | 'minute'>('hour');
  const [hour, setHour] = useState(0);
  const [minute, setMinute] = useState('');
  const [pm, setPm] = useState(false);

  function open() {
    const [initialHour, initialMinute] = value.split(':').map(Number);
    setHour(initialHour % 12);
    setMinute(pad(initialMinute));
    setPm(initialHour >= 12);
    setStep('hour');
    setVisible(true);
  }

  function close() {
    setVisible(false);
  }

  function confirm() {
    close();
    onChange(`${pad(hour + (pm ? 12 : 0))}:${pad(Number(minute))}`);
  }

  return (
    <>
      <Button title={buttonTitle ?? title} accessibilityLabel={title} icon={buttonTitle ? undefined : "clock"} trailingIcon={buttonTitle ? "chevron-down" : undefined}
        secondary disabled={disabled} onPress={open} />
      <ClockDialog title={title} visible={visible} onClose={close}>
        <Choices label="Clock dial" options={[{ label: 'Hour', value: 'hour' }, { label: 'Minute', value: 'minute' }]}
          selected={step} onChange={setStep} />
        <ClockDial mode={step} selected={step === 'hour' ? hour : minute === '' ? null : Number(minute) / 5}
          center={`${hour || 12}:${minute.padStart(2, '0')}`} onSelect={(index) => {
            if (step === 'hour') {
              setHour(index);
              setStep('minute');
            } else {
              setMinute(pad(index * 5));
            }
          }} />
        <View style={styles.row}>
          <View style={styles.grow}>
            <Field label="Exact minute" inputMode="numeric" maxLength={2} value={minute}
              onChangeText={(text) => setMinute(text.replace(/[^0-9]/g, ''))} />
          </View>
          <Choices label="AM or PM" options={[{ label: 'AM', value: 'AM' }, { label: 'PM', value: 'PM' }]}
            selected={pm ? 'PM' : 'AM'} onChange={(period) => setPm(period === 'PM')} />
        </View>
        <Button title="Set time" onPress={confirm} disabled={minute === '' || Number(minute) > 59} />
        <Button title="Cancel" onPress={close} quiet />
      </ClockDialog>
    </>
  );
}

function hourLabel(hours: number) {
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

export function RepeatClockPicker({ hours, disabled, onChange }: {
  hours: number | null; disabled?: boolean; onChange: (hours: number | null) => void;
}) {
  const [visible, setVisible] = useState(false);

  function select(value: number | null) {
    setVisible(false);
    onChange(value);
  }

  return (
    <>
      <Button title={hours === null ? 'Off' : hourLabel(hours)}
        accessibilityLabel={hours === null ? 'Repeat reminder off' : `Repeat every ${hourLabel(hours)}`}
        trailingIcon="chevron-down" secondary disabled={disabled} onPress={() => setVisible(true)} />
      <ClockDialog title="Repeat every" visible={visible} onClose={() => setVisible(false)}>
        <ClockDial mode="duration" selected={hours === null ? null : hours % 12}
          center={hours === null ? 'Hours' : hourLabel(hours)} onSelect={(index) => select(index || 12)} />
        <Button title="Turn off repeats" onPress={() => select(null)} secondary />
        <Button title="Cancel" onPress={() => setVisible(false)} quiet />
      </ClockDialog>
    </>
  );
}

function ClockDialog({ title, visible, onClose, children }: {
  title: string; visible: boolean; onClose: () => void; children: ReactNode;
}) {
  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <ScrollView style={local.scrim} contentContainerStyle={local.overlay} keyboardShouldPersistTaps="handled">
        <View testID="reminder-sheet" style={local.panel} accessibilityViewIsModal>
          <Card>
            <Text accessibilityRole="header" style={styles.sectionTitle}>{title}</Text>
            {children}
          </Card>
        </View>
      </ScrollView>
    </Modal>
  );
}

function ClockDial({ mode, selected, center, onSelect }: {
  mode: 'hour' | 'minute' | 'duration'; selected: number | null; center: string; onSelect: (index: number) => void;
}) {
  return (
    <View testID="clock-face" style={local.dial}>
      {ticks.map((index) => {
        const angle = index * Math.PI / 6;
        const label = mode === 'minute' ? pad(index * 5) : String(index || 12);
        const accessibilityLabel = mode === 'duration' ? hourLabel(index || 12) : `${label} ${mode}`;
        return (
          <Pressable key={index} testID="clock-tick" accessibilityRole="button" accessibilityLabel={accessibilityLabel}
            aria-pressed={selected === index} onPress={() => onSelect(index)}
            style={[local.tick, selected === index && local.selected, {
              left: 100 + 94 * Math.sin(angle), top: 100 - 94 * Math.cos(angle),
            }]}>
            <Text style={[styles.label, selected === index && local.selectedText]}>{label}</Text>
          </Pressable>
        );
      })}
      <Text pointerEvents="none" style={local.center}>{center}</Text>
    </View>
  );
}

const local = StyleSheet.create({
  scrim: { backgroundColor: colors.scrim },
  overlay: { flexGrow: 1, justifyContent: 'flex-end', alignItems: 'center', padding: 12 },
  panel: { width: '100%', maxWidth: 406 },
  dial: { width: 244, height: 244, borderRadius: 122, backgroundColor: colors.neutralSurface,
    alignSelf: 'center', alignItems: 'center', justifyContent: 'center' },
  tick: { position: 'absolute', width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  selected: { backgroundColor: colors.accent },
  selectedText: { color: colors.onAccent },
  center: { color: colors.textPrimary, fontSize: 29, fontVariant: ['tabular-nums'], fontWeight: '800' },
});
