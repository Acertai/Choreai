import { useRef, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { saveReminder } from './backend';
import { messageOf, reminderIntervalLabel, reminderIntervals, type ReminderPreference } from './models';
import { Button, Card, Choices, Field, Notice, styles } from './ui';

export function ReminderSettings({
  title, defaultTime, preference, onSaved,
}: { title: string; defaultTime: string; preference: ReminderPreference; onSaved: (saved: ReminderPreference) => void }) {
  const [draft, setDraft] = useState<ReminderPreference | null>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState('');
  const current = draft ?? preference;

  function update(change: Partial<ReminderPreference>) {
    setError('');
    setDraft({ ...current, ...change });
  }

  async function save() {
    if (saving.current || !draft) return;
    const preferredTime = draft.preferred_time.trim().slice(0, 5);
    if (!draft.uses_default_time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(preferredTime)) {
      setError('Enter a time from 00:00 to 23:59.');
      return;
    }
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const after = await saveReminder({ ...draft, preferred_time: preferredTime });
      onSaved(after);
      setDraft(null);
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
      <View style={styles.row}>
        <Text style={[styles.label, styles.grow]}>Use default time ({defaultTime.slice(0, 5)})</Text>
        <Switch accessibilityLabel={`Use default time for ${title}`} value={current.uses_default_time} disabled={busy}
          onValueChange={(uses_default_time) => update({ uses_default_time, preferred_time: defaultTime })} />
      </View>
      {!current.uses_default_time && <Field label={`${title} time (24-hour)`} value={current.preferred_time.slice(0, 5)} maxLength={5}
        onChangeText={(preferred_time) => update({ preferred_time })} editable={!busy} placeholder="09:00" />}
      <Choices label="Repeat while action is needed" prefix={title}
        options={[null, ...reminderIntervals].map(value => ({ value, label: reminderIntervalLabel(value) }))}
        selected={current.repeat_minutes} onChange={repeat_minutes => update({ repeat_minutes })} disabled={busy} />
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
