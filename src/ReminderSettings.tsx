import { useRef, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { saveReminder } from './backend';
import { ClockPicker, clockTime, RepeatClockPicker } from './ClockPicker';
import { messageOf, type ReminderPreference } from './models';
import { Button, Disclosure, Notice, styles } from './ui';

export function ReminderSettings({
  title, defaultTime, preference, onSaved,
}: { title: string; defaultTime: string; preference: ReminderPreference; onSaved: (saved: ReminderPreference) => void }) {
  const [draft, setDraft] = useState<ReminderPreference | null>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState('');
  const current = draft ?? preference;
  const firstTime = current.uses_default_time ? defaultTime : current.preferred_time;
  const repeatMinutes = current.repeat_minutes === null ? null : Math.max(current.repeat_minutes, 60);

  function update(change: Partial<ReminderPreference>) {
    setError('');
    setDraft({ ...current, repeat_minutes: repeatMinutes, ...change });
  }

  async function save() {
    if (saving.current || !draft) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const after = await saveReminder(draft);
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
    <Disclosure title={title} compact>
      <View style={styles.row}>
        <View style={[styles.field, styles.grow]}>
          <Text style={styles.label} aria-hidden>First reminder</Text>
          <ClockPicker title={`First reminder at ${clockTime(firstTime)}`} buttonTitle={clockTime(firstTime)}
            value={firstTime} disabled={busy} onChange={(preferred_time) => update({ preferred_time, uses_default_time: false })} />
        </View>
        <View style={[styles.field, styles.grow]}>
          <Text style={styles.label} aria-hidden>Repeat every</Text>
          <RepeatClockPicker hours={repeatMinutes === null ? null : repeatMinutes / 60}
            disabled={busy} onChange={(hours) => update({ repeat_minutes: hours === null ? null : hours * 60 })} />
        </View>
      </View>
      {!current.uses_default_time && (
        <Button title={`Use chore default (${clockTime(defaultTime)})`} quiet disabled={busy}
          onPress={() => update({ uses_default_time: true, preferred_time: defaultTime })} />
      )}
      <View style={styles.row}>
        <Text style={[styles.label, styles.grow]}>Mute {title} reminders</Text>
        <Switch accessibilityLabel={`Mute ${title} reminders`} value={current.muted} disabled={busy}
          onValueChange={(muted) => update({ muted })} />
      </View>
      {error ? <Notice message={error} error /> : null}
      {draft && <Button title="Save reminders" accessibilityLabel={`Save ${title} reminders`} onPress={save} busy={busy} />}
    </Disclosure>
  );
}
