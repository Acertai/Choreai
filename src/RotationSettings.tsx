import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { saveLineup, setFirstAssignee } from './backend';
import { messageOf, type ChoreKind, type Lineup, type Overview } from './models';
import { Button, Card, Icon, Notice, colors, styles } from './ui';

type SaveTarget = 'lineup' | ChoreKind;

export function RotationSettings({ overview, refresh }: { overview: Overview; refresh: () => Promise<void> }) {
  const [draft, setDraft] = useState<Lineup | null>(null);
  const [saved, setSaved] = useState<Lineup | null>(null);
  const [choices, setChoices] = useState<Partial<Record<ChoreKind, string>>>({});
  const [started, setStarted] = useState<Partial<Record<ChoreKind, string>>>({});
  const [busy, setBusy] = useState<SaveTarget | null>(null);
  const saving = useRef(false);
  const [error, setError] = useState<{ target: SaveTarget; message: string } | null>(null);
  const canManage = overview.member.is_admin;
  const lineup = saved && saved.lineup_revision > overview.lineup_revision ? saved : overview;
  const members = draft?.members ?? lineup.members;

  function move(index: number, direction: -1 | 1) {
    const shifted = members.slice();
    [shifted[index], shifted[index + direction]] = [shifted[index + direction], shifted[index]];
    setDraft({ members: shifted, lineup_revision: draft?.lineup_revision ?? lineup.lineup_revision });
    setError(null);
  }

  async function save(target: SaveTarget) {
    if (saving.current) return;
    saving.current = true;
    setBusy(target);
    setError(null);
    try {
      if (target === 'lineup' && draft) {
        const committed = await saveLineup(draft.members.map(({ id }) => id), draft.lineup_revision);
        setSaved(committed);
        setDraft(null);
      } else if (target !== 'lineup') {
        const memberId = choices[target];
        if (!memberId) return;
        await setFirstAssignee(target, memberId);
        setStarted((previous) => ({ ...previous, [target]: memberId }));
      }
    } catch (failure) {
      if (target === 'lineup' && failure && typeof failure === 'object' && 'code' in failure && failure.code === 'PT409') {
        setDraft(null);
      }
      setError({ target, message: messageOf(failure) });
    } finally {
      await refresh();
      saving.current = false;
      setBusy(null);
    }
  }

  return (
    <>
      <Card>
        <Text accessibilityRole="header" style={styles.sectionTitle}>Household lineup</Text>
        <Text style={styles.paragraph}>Kitchen and Trash use this order and track their turns separately.</Text>
        {members.map((member, index) => (
          <View style={styles.row} key={member.id}>
            <Text style={styles.small}>{index + 1}</Text>
            <View style={styles.grow}>
              <Text style={styles.label}>{member.name}{member.id === overview.member.id ? ' (you)' : ''}</Text>
            </View>
            {canManage && (
              <>
                <Pressable accessibilityRole="button" accessibilityLabel={`Move ${member.name} up`}
                  accessibilityState={{ disabled: index === 0 || busy !== null }} disabled={index === 0 || busy !== null}
                  style={[styles.iconWell, index === 0 && styles.dimmed]} onPress={() => move(index, -1)}>
                  <Icon name="chevron-up" />
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel={`Move ${member.name} down`}
                  accessibilityState={{ disabled: index === members.length - 1 || busy !== null }}
                  disabled={index === members.length - 1 || busy !== null}
                  style={[styles.iconWell, index === members.length - 1 && styles.dimmed]} onPress={() => move(index, 1)}>
                  <Icon name="chevron-down" />
                </Pressable>
              </>
            )}
          </View>
        ))}
        {error?.target === 'lineup' && <Notice message={error.message} error />}
        {canManage && (
          <Button title="Save lineup" onPress={() => save('lineup')} busy={busy === 'lineup'} disabled={!draft || busy !== null} />
        )}
      </Card>
      {overview.chores.map((chore) => {
        const startedMember = lineup.members.find(({ id }) => id === started[chore.kind]);
        const current = overview.assignments.find(({ kind }) => kind === chore.kind);
        return (
          <Card key={chore.kind}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>{chore.title} rotation</Text>
            {error?.target === chore.kind && <Notice message={error.message} error />}
            {chore.initialized || startedMember ? (
              <Text style={styles.paragraph}>
                {current || startedMember ? `Assigned to ${current?.assignee_name ?? startedMember?.name}` : 'Rotation started.'}
              </Text>
            ) : canManage ? (
              <>
                <Text style={styles.paragraph}>Choose the first assignee to start {chore.title.toLowerCase()}.</Text>
                <View accessibilityRole="radiogroup" style={local.options}>
                  {lineup.members.map((member) => {
                    const checked = choices[chore.kind] === member.id;
                    return (
                      <Pressable key={member.id} accessibilityRole="radio" accessibilityLabel={`${chore.title} first assignee ${member.name}`}
                        accessibilityState={{ checked, disabled: busy !== null }} disabled={busy !== null}
                        onPress={() => setChoices((previous) => ({ ...previous, [chore.kind]: member.id }))}
                        style={[local.option, checked && local.selected]}>
                        <Text style={styles.label}>{member.name}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Button title={`Start ${chore.title}`} onPress={() => save(chore.kind)}
                  disabled={!choices[chore.kind] || busy !== null} busy={busy === chore.kind} />
              </>
            ) : <Text style={styles.paragraph}>A household admin can choose the first assignee.</Text>}
          </Card>
        );
      })}
    </>
  );
}

const local = StyleSheet.create({
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  option: { borderColor: colors.line, borderWidth: 1, borderRadius: 13, padding: 11, minHeight: 44 },
  selected: { backgroundColor: colors.paleGreen, borderColor: colors.green },
});
