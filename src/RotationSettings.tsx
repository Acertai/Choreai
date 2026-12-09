import { useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { saveLineup } from './backend';
import { messageOf, type Lineup, type Member, type Overview } from './models';
import { Button, Card, Icon, Notice, styles } from './ui';

export function RotationOrder({ members, onChange, onRemove, busy = false }: {
  members: Member[]; onChange?: (members: Member[]) => void; onRemove?: (id: string) => void; busy?: boolean;
}) {
  function move(index: number, delta: number) {
    const ordered = members.slice();
    [ordered[index], ordered[index + delta]] = [ordered[index + delta], ordered[index]];
    onChange?.(ordered);
  }
  return <>
    {members.map((member, index) => (
      <View style={styles.row} key={member.id}>
        <Text style={styles.small}>{index + 1}</Text>
        <Text style={[styles.label, styles.grow]}>{member.name}</Text>
        {onChange && ([-1, 1] as const).map(delta => {
          const disabled = busy || index + delta < 0 || index + delta >= members.length;
          return <Pressable key={delta} accessibilityRole="button" accessibilityLabel={`Move ${member.name} ${delta < 0 ? 'up' : 'down'}`}
            accessibilityState={{ disabled }} disabled={disabled} style={[styles.iconWell, disabled && styles.dimmed]}
            onPress={() => move(index, delta)}>
            <Icon name={delta < 0 ? 'chevron-up' : 'chevron-down'} />
          </Pressable>;
        })}
        {onRemove && <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${member.name}`}
          style={styles.iconWell} disabled={busy} onPress={() => onRemove(member.id)}><Icon name="minus" /></Pressable>}
      </View>
    ))}
  </>;
}

export function RotationSettings({ overview, refresh }: { overview: Overview; refresh: () => Promise<void> }) {
  const [draft, setDraft] = useState<Lineup | null>(null);
  const [saved, setSaved] = useState<Lineup | null>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState('');
  const lineup = saved && saved.lineup_revision > overview.lineup_revision ? saved : overview;
  async function save() {
    if (saving.current || !draft) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      setSaved(await saveLineup(draft.members.map(({ id }) => id), draft.lineup_revision));
      setDraft(null);
    } catch (failure) {
      if (failure && typeof failure === 'object' && 'code' in failure && failure.code === 'PT409') setDraft(null);
      setError(messageOf(failure));
    } finally {
      await refresh();
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <Card>
      <Text accessibilityRole="header" style={styles.sectionTitle}>Household lineup</Text>
      <Text style={styles.paragraph}>Chores that follow this order use it at their next handoff.</Text>
      <RotationOrder members={draft?.members ?? lineup.members} busy={busy} onChange={overview.member.is_admin ? members => {
        setDraft({ members, lineup_revision: draft?.lineup_revision ?? lineup.lineup_revision });
        setError('');
      } : undefined} />
      {error ? <Notice message={error} error /> : null}
      {overview.member.is_admin && <Button title="Save lineup" onPress={save} busy={busy} disabled={!draft} />}
    </Card>
  );
}
