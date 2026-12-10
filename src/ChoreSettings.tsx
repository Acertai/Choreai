import { useRef, useState } from 'react';
import { Text } from 'react-native';
import { archiveChore, createChore, setFirstAssignee, updateChore } from './backend';
import { configurationFromDraft, initialChoreDraft } from './chore-draft';
import { ClockPicker, clockTime } from './ClockPicker';
import { messageOf, type Chore, type ChoreConfiguration, type Member, type Overview } from './models';
import { RotationOrder } from './RotationSettings';
import { Button, Card, Choices, Disclosure, Field, Notice, ScreenHeader, styles } from './ui';

const completionOptions: { value: ChoreConfiguration['completion_mode']; label: string }[] = [
  { value: 'done', label: 'Mark done' }, { value: 'photo', label: 'Photo' },
  { value: 'done_or_photo', label: 'Mark done or photo' }, { value: 'photo_with_approval', label: 'Photo with approval' },
];
const timingOptions: { value: ChoreConfiguration['timing_anchor']; label: string }[] = [
  { value: 'scheduled_date', label: 'Previous scheduled date' }, { value: 'completion_date', label: 'Previous completion date' },
];
const openingOptions: { value: ChoreConfiguration['opening_mode']; label: string }[] = [
  { value: 'at_handoff', label: 'As soon as the previous person finishes' }, { value: 'on_reminder_day', label: 'On the reminder day' },
  { value: 'at_reminder_time', label: 'At the first reminder time' },
];

function rotationMembers(ids: string[] | null, members: Member[]) {
  if (ids === null) return members;
  return ids.flatMap(id => members.find(member => member.id === id) ?? []);
}

export function ChoreSettings({ chore, startOnly, overview, close, refresh }: {
  chore?: Chore; startOnly?: boolean; overview: Overview; close: () => void; refresh: () => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => initialChoreDraft(chore));
  const [firstId, setFirstId] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');
  const saving = useRef(false);
  const order = rotationMembers(draft.rotation_member_ids, overview.members);
  const first = order.find(member => member.id === firstId);
  const chooseFirst = !chore || startOnly;
  const title = startOnly ? `Start ${chore?.title}` : chore ? `Edit ${chore.title}` : 'New chore';

  function update(change: Partial<typeof draft>) {
    setDraft(current => ({ ...current, ...change }));
    setError('');
  }
  async function save() {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      if (chooseFirst && !first) throw new Error('Choose who goes first.');
      if (startOnly && chore && first) {
        await setFirstAssignee(chore.id, first.id);
      } else {
        const settings = configurationFromDraft(draft, overview.members);
        if (chore) await updateChore(chore.id, settings, chore.revision);
        else if (first) await createChore(settings, first.id);
      }
      await refresh();
      close();
    } catch (failure) {
      setError(messageOf(failure));
      await refresh();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function remove() {
    if (!chore || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      await archiveChore(chore.id, chore.revision);
      await refresh();
      close();
    } catch (failure) {
      setError(messageOf(failure));
      await refresh();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  if (confirmDelete && chore) return <>
    <ScreenHeader title="Delete chore" onBack={() => { if (!busy) setConfirmDelete(false); }} />
    <Card>
      <Text style={styles.cardTitle}>Delete {chore.title}?</Text>
      <Text style={styles.paragraph}>This removes the chore from everyone’s schedule and stops its reminders. Completed entries stay in History.</Text>
      {error && <Notice error message={error} />}
      <Button title="Delete chore" onPress={remove} busy={busy} />
      <Button title="Keep chore" secondary disabled={busy} onPress={() => { setError(''); setConfirmDelete(false); }} />
    </Card>
  </>;

  return <>
    <ScreenHeader title={title} onBack={close} />
    {!startOnly && <>
      <Card>
        <Field label="Title" value={draft.title} onChangeText={title => update({ title })} />
      </Card>
      <Card>
        <Choices label="Completion" prefix="" options={completionOptions} selected={draft.completion_mode}
          onChange={completion_mode => update({ completion_mode })} />
        {draft.completion_mode === 'photo_with_approval' && <>
          <Field label="Approvals required" keyboardType="number-pad" value={draft.approvals_required}
            onChangeText={approvals_required => update({ approvals_required })} />
          <Text style={styles.small}>Any other household member can review. Up to {overview.members.length - 1} can approve.</Text>
        </>}
      </Card>
    </>}
    {!startOnly && (
      <Card>
        <ClockPicker title={`Remind at ${clockTime(draft.default_reminder_time)}`}
          value={draft.default_reminder_time} onChange={default_reminder_time => update({ default_reminder_time })} />
        {Number(draft.delay_days) > 0 && (
          <Text style={styles.small}>Reminders are delayed by {draft.delay_days} calendar {draft.delay_days === '1' ? 'day' : 'days'}.</Text>
        )}
      </Card>
    )}
    {chooseFirst && (
      <Card>
        <Choices label="Who goes first?" options={order.map(m => ({ value: m.id, label: m.name }))}
          selected={first?.id ?? ''} onChange={setFirstId} />
      </Card>
    )}
    {!startOnly && (
      <Card>
        <Disclosure title="More options">
          <Field label="Instructions" multiline value={draft.instructions} onChangeText={instructions => update({ instructions })} />
          <Field label="Checklist (one item per line)" multiline value={draft.checklist} onChangeText={checklist => update({ checklist })} />
          <Field label="Wait before the next reminder (days)" keyboardType="number-pad" value={draft.delay_days}
            onChangeText={delay_days => update({ delay_days })} />
          <Choices label="Count delay from" prefix="" options={timingOptions} selected={draft.timing_anchor}
            onChange={timing_anchor => update({ timing_anchor })} />
          <Choices label="When can the next person start?" prefix="" options={openingOptions} selected={draft.opening_mode}
            onChange={opening_mode => update({ opening_mode })} />
          <Choices label="Rotation" prefix="" options={[
            { value: 'shared', label: 'Household lineup' }, { value: 'custom', label: 'Custom rotation' },
          ]} selected={draft.rotation_member_ids === null ? 'shared' : 'custom'} onChange={value => {
            update({ rotation_member_ids: value === 'shared' ? null : draft.rotation_member_ids ?? overview.members.map(m => m.id) });
          }} />
          {draft.rotation_member_ids !== null && <>
            <RotationOrder members={order} onChange={members => update({ rotation_member_ids: members.map(m => m.id) })}
              onRemove={id => update({ rotation_member_ids: order.filter(m => m.id !== id).map(m => m.id) })} />
            {overview.members.filter(m => !order.includes(m)).map(member => (
              <Button key={member.id} title={`Add ${member.name}`} secondary
                onPress={() => update({ rotation_member_ids: [...order.map(m => m.id), member.id] })} />
            ))}
          </>}
        </Disclosure>
      </Card>
    )}
    {error ? <Notice error message={error} /> : null}
    {chore && !startOnly && <Text style={styles.small}>Changes apply the next time someone gets this chore.</Text>}
    <Button title={startOnly ? 'Start chore' : chore ? 'Save changes' : 'Create chore'} busy={busy} onPress={save} />
    <Button title="Cancel" secondary disabled={busy} onPress={close} />
    {chore && !startOnly && <Button title="Delete chore" quiet disabled={busy} onPress={() => {
      setError('');
      setConfirmDelete(true);
    }} />}
  </>;
}
