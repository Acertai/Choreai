import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { saveReminder } from './backend';
import { messageOf, reminderIntervalLabel, reminderIntervals, type ReminderPreference } from './models';
import { Button, Card, Field, Notice, colors, styles } from './ui';

export function ReminderSettings({
  title, preference, refresh,
}: { title: string; preference: ReminderPreference; refresh: () => void }) {
  const [draft, setDraft] = useState<ReminderPreference | null>(null);
  const [saved, setSaved] = useState<{ before: ReminderPreference; after: ReminderPreference }>();
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState('');
  const current = draft ?? (saved?.before === preference ? saved.after : preference);

  function update(change: Partial<ReminderPreference>) {
    setError('');
    setDraft({ ...current, ...change });
  }

  async function save() {
    if (saving.current || !draft) return;
    const preferredTime = draft.preferred_time.trim().slice(0, 5);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(preferredTime)) {
      setError('Enter a time from 00:00 to 23:59.');
      return;
    }
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const after = await saveReminder({ ...draft, preferred_time: preferredTime });
      setSaved({ before: preference, after });
      setDraft(null);
      refresh();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <Card>
      <Text accessibilityRole="header" style={styles.sectionTitle}>{title} reminders</Text>
      <Field label={`${title} time (24-hour)`} value={current.preferred_time.slice(0, 5)} maxLength={5}
        onChangeText={(preferred_time) => update({ preferred_time })} editable={!busy} placeholder="09:00" />
      <View style={styles.stack}>
        <Text style={styles.label}>Repeat while action is needed</Text>
        <View accessibilityRole="radiogroup" style={local.options}>
          {[null, ...reminderIntervals].map((minutes) => {
            const checked = current.repeat_minutes === minutes;
            const label = reminderIntervalLabel(minutes);
            return (
              <Pressable key={label} accessibilityRole="radio" accessibilityLabel={`${title} ${label}`}
                accessibilityState={{ checked, disabled: busy }} disabled={busy} onPress={() => update({ repeat_minutes: minutes })}
                style={[local.option, checked && local.selected]}>
                <Text style={styles.label}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      <View style={styles.row}>
        <Text style={[styles.label, styles.grow]}>Mute {title} reminders</Text>
        <Switch accessibilityLabel={`Mute ${title} reminders`} value={current.muted}
          disabled={busy} onValueChange={(muted) => update({ muted })} />
      </View>
      {error ? <Notice message={error} error /> : null}
      <Button title={`Save ${title} reminders`} onPress={save} disabled={!draft} busy={busy} />
    </Card>
  );
}

const local = StyleSheet.create({
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  option: { borderColor: colors.line, borderWidth: 1, borderRadius: 13, padding: 11, minHeight: 44 },
  selected: { backgroundColor: colors.paleGreen, borderColor: colors.green },
});
