import { useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { archiveChore, saveChore } from './backend';
import {
  defaultReminderIntervalMinutes, messageOf, reminderIntervalLabel, reminderIntervals, type ChoreSchedule, type Overview,
} from './models';
import { Button, Card, Field, Notice, ScreenHeader, colors, styles } from './ui';

export function ChoreEditor({
  overview, chore, onClose, onSaved,
}: { overview: Overview; chore: ChoreSchedule | null; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(chore?.title ?? '');
  const [instructions, setInstructions] = useState(chore?.instructions ?? '');
  const [startDate, setStartDate] = useState(chore?.starts_on ?? overview.today);
  const [time, setTime] = useState(chore?.first_reminder.slice(0, 5) ?? '09:00');
  const [interval, setInterval] = useState(chore?.reminder_interval_minutes ?? defaultReminderIntervalMinutes);
  const [rotation, setRotation] = useState(chore?.rotation_offset ?? 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save() {
    const date = new Date(startDate + 'T00:00:00Z');
    if (!title.trim()) return setError('Enter a chore name.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== startDate) {
      return setError('Enter a real start date in YYYY-MM-DD format.');
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return setError('Enter a 24-hour time like 09:00 or 18:30.');
    setBusy(true);
    setError('');
    try {
      await saveChore({
        id: chore?.id, title, instructions, starts_on: startDate, first_reminder: time,
        reminder_interval_minutes: interval, rotation_offset: rotation,
      });
      onSaved();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  function confirmArchive() {
    if (!chore) return;
    const id = chore.id;
    Alert.alert('Archive this chore?', 'Future assignments will stop. Open assignments still need photo proof.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Archive', style: 'destructive', onPress: async () => {
        setBusy(true);
        try {
          await archiveChore(id);
          onSaved();
        } catch (failure) {
          setError(messageOf(failure));
        } finally {
          setBusy(false);
        }
      } },
    ]);
  }

  return (
    <>
      <ScreenHeader title="Chore schedules" onBack={onClose} />
      <Text accessibilityRole="header" style={styles.display}>{chore ? 'Edit chore' : 'New chore'}</Text>
      <Card>
        <Field label="Chore name" value={title} onChangeText={setTitle} maxLength={80} placeholder="Kitchen cleanup" />
        <Field label="Instructions (optional)" value={instructions} onChangeText={setInstructions} maxLength={500} multiline />
        <Field label="Rotation start (YYYY-MM-DD)" value={startDate} onChangeText={setStartDate} maxLength={10} keyboardType="numbers-and-punctuation" />
        <Field label="First reminder (24-hour time)" value={time} onChangeText={setTime} maxLength={5} keyboardType="numbers-and-punctuation" />
        <Text style={styles.small}>Times use {overview.time_zone.replace(/_/g, ' ')}.</Text>
        <Text style={styles.label}>Reminder frequency</Text>
        <View style={local.chips}>
          {reminderIntervals.map((minutes) => (
            <Pressable
              key={minutes}
              accessibilityRole="button"
              accessibilityState={{ selected: interval === minutes }}
              onPress={() => setInterval(minutes)}
              style={[local.chip, interval === minutes && local.selected]}
            >
              <Text style={[styles.label, interval === minutes && local.selectedText]}>
                Every {reminderIntervalLabel(minutes)}
              </Text>
            </Pressable>
          ))}
        </View>
        {chore && <Text style={styles.small}>Frequency changes apply to the current turn. Other edits apply to future turns.</Text>}
        {!chore?.rotation_started && (
          <>
            <Text style={styles.label}>First assignee</Text>
            <View style={local.chips}>
              {overview.members.map((member) => (
                <Pressable
                  key={member.position}
                  accessibilityRole="button"
                  accessibilityState={{ selected: rotation === member.position }}
                  onPress={() => setRotation(member.position)}
                  style={[local.chip, rotation === member.position && local.selected]}
                >
                  <Text style={[styles.label, rotation === member.position && local.selectedText]}>{member.name}</Text>
                </Pressable>
              ))}
            </View>
          </>
        )}
        <Text style={styles.small}>The next person takes over after photo proof is saved. A chore can start one turn per day.</Text>
      </Card>
      {error ? <Notice message={error} error /> : null}
      <Button title="Save chore" icon="check" onPress={save} busy={busy} />
      {chore && <Button title="Archive schedule" icon="archive" secondary onPress={confirmArchive} disabled={busy} />}
    </>
  );
}

const local = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 45, paddingHorizontal: 13, borderRadius: 15, justifyContent: 'center', backgroundColor: colors.paleGreen },
  selected: { backgroundColor: colors.green },
  selectedText: { color: colors.paper },
});
