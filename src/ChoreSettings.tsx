import { useRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { archiveChore, createChore, setFirstAssignee, updateChore } from './backend';
import { configurationFromDraft, initialChoreDraft } from './chore-draft';
import { ClockPicker, clockTime } from './ClockPicker';
import { messageOf, type Chore, type ChoreConfiguration, type Member, type Overview } from './models';
import { RotationOrder } from './RotationSettings';
import { Button, Card, Choices, Disclosure, Field, Notice, ScreenHeader, styles } from './ui';

const completionOptions: { value: ChoreConfiguration['completion_mode']; label: string }[] = [
  { value: 'done_or_photo', label: 'Optional' }, { value: 'photo_with_approval', label: 'Mandatory' },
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
        <Choices label="Photo" prefix="" options={completionOptions} selected={draft.completion_mode}
          onChange={completion_mode => update({ completion_mode })} />
        <View style={styles.row}>
          <Text style={[styles.label, styles.grow]}>Approvals for an uploaded photo</Text>
          <TextInput accessibilityLabel="Approvals for an uploaded photo" keyboardType="number-pad"
            value={draft.approvals_required} style={[styles.input, { width: 58, textAlign: 'center' }]}
            onChangeText={approvals_required => update({ approvals_required })} />
        </View>
      </Card>
    </>}
    {!startOnly && (
      <Card>
        <ClockPicker title={`Remind at ${clockTime(draft.default_reminder_time)}`}
          value={draft.default_reminder_time} onChange={default_reminder_time => update({ default_reminder_time })} />
        {!chore && <Text style={styles.small}>The first person can start right away. If the reminder time has passed today, it is scheduled for tomorrow.</Text>}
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
    {chore && !startOnly && <Text style={styles.small}>A photo already awaiting approval keeps its current approval rule.</Text>}
    <Button title={startOnly ? 'Start chore' : chore ? 'Save changes' : 'Create chore'} busy={busy} onPress={save} />
    <Button title="Cancel" secondary disabled={busy} onPress={close} />
    {chore && !startOnly && <Button title="Delete chore" quiet disabled={busy} onPress={() => {
      setError('');
      setConfirmDelete(true);
    }} />}
  </>;
}
