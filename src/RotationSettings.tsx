import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Animated, PanResponder, Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { saveLineup } from './backend';
import { messageOf, type Lineup, type Member, type Overview } from './models';
import { Button, Card, Disclosure, Icon, Notice, colors, styles } from './ui';

const rowGap = 4;
type RowLayout = { y: number; height: number };
type Drag = { memberId: string; targetId: string; layouts: Map<string, RowLayout> };

export function RotationOrder({ members, onChange, onRemove, busy = false, draggable = false }: {
  members: Member[]; onChange?: (members: Member[]) => void; onRemove?: (id: string) => void;
  busy?: boolean; draggable?: boolean;
}) {
  const rowHeights = useRef(new Map<string, number>());
  const pendingDrag = useRef<Drag | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [dragOffset] = useState(() => new Animated.Value(0));
  const canDrag = draggable && !!onChange && members.length > 1;
  const sourceIndex = members.findIndex(({ id }) => id === drag?.memberId);
  const targetIndex = members.findIndex(({ id }) => id === drag?.targetId);
  const dragHeight = drag ? (drag.layouts.get(drag.memberId)?.height ?? 0) + rowGap : 0;

  function move(from: number, to: number) {
    const ordered = members.slice();
    const [member] = ordered.splice(from, 1);
    ordered.splice(to, 0, member);
    onChange?.(ordered);
  }

  function track(next: Drag | null) {
    pendingDrag.current = next;
    setDrag(next);
  }

  function startDrag(memberId: string) {
    const layouts = new Map<string, RowLayout>();
    let y = 0;
    for (const { id } of members) {
      const height = rowHeights.current.get(id) || 44;
      layouts.set(id, { y, height });
      y += height + rowGap;
    }
    dragOffset.setValue(0);
    track({ memberId, targetId: memberId, layouts });
  }

  function hover(deltaY: number) {
    const current = pendingDrag.current;
    if (!current) return;
    const source = current.layouts.get(current.memberId);
    if (!source || !Number.isFinite(deltaY)) return;
    dragOffset.setValue(deltaY);
    const center = source.y + source.height / 2 + deltaY;
    let targetId = current.memberId;
    let distance = Infinity;
    for (const { id } of members) {
      const row = current.layouts.get(id);
      if (!row?.height) continue;
      const gap = Math.abs(row.y + row.height / 2 - center);
      if (gap < distance) {
        distance = gap;
        targetId = id;
      }
    }
    if (targetId !== current.targetId) track({ ...current, targetId });
  }

  function drop() {
    const current = pendingDrag.current;
    track(null);
    if (!current || busy || current.memberId === current.targetId) return;
    const from = members.findIndex(({ id }) => id === current.memberId);
    const to = members.findIndex(({ id }) => id === current.targetId);
    if (from !== -1 && to !== -1) move(from, to);
  }

  return (
    <View style={local.lineup}>
      {members.map((member, index) => {
        const active = index === sourceIndex;
        let shift = 0;
        if (index > sourceIndex && index <= targetIndex) shift = -dragHeight;
        if (index < sourceIndex && index >= targetIndex) shift = dragHeight;
        const position = (active ? targetIndex : index + Math.sign(shift)) + 1;
        function nudge(delta: number) {
          const next = index + delta;
          if (!busy && !drag && next >= 0 && next < members.length) move(index, next);
        }
        const profile = <>
          <Text style={[styles.small, draggable && local.position]}>{position}</Text>
          <Text style={[styles.label, styles.grow]}>{member.name}</Text>
        </>;

        return (
          <LineupRow key={member.id} dragOffset={active ? dragOffset : null} shift={shift} dragging={drag !== null}
            onLayout={canDrag ? ({ nativeEvent }) => rowHeights.current.set(member.id, nativeEvent.layout.height) : undefined}>
            {canDrag ? (
              <DraggableProfile label={`${member.name}, position ${position} of ${members.length}`}
                disabled={busy || (drag !== null && !active)} active={active}
                canMoveUp={index > 0} canMoveDown={index < members.length - 1} onNudge={nudge}
                onStart={() => startDrag(member.id)} onMove={hover} onDrop={drop} onCancel={() => track(null)}>
                {profile}
              </DraggableProfile>
            ) : profile}
            {onChange && !draggable && ([-1, 1] as const).map(delta => {
              const disabled = busy || !!drag || index + delta < 0 || index + delta >= members.length;
              return <Pressable key={delta} accessibilityRole="button" accessibilityLabel={`Move ${member.name} ${delta < 0 ? 'up' : 'down'}`}
                accessibilityState={{ disabled }} disabled={disabled} style={[styles.iconWell, disabled && styles.dimmed]}
                onPress={() => nudge(delta)}>
                <Icon name={delta < 0 ? 'chevron-up' : 'chevron-down'} />
              </Pressable>;
            })}
            {onRemove && <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${member.name}`}
              style={styles.iconWell} disabled={busy} onPress={() => onRemove(member.id)}><Icon name="minus" /></Pressable>}
          </LineupRow>
        );
      })}
    </View>
  );
}

function LineupRow({ dragOffset, shift, dragging, onLayout, children }: {
  dragOffset: Animated.Value | null; shift: number; dragging: boolean;
  onLayout?: ComponentProps<typeof View>['onLayout']; children: ReactNode;
}) {
  const [offset] = useState(() => new Animated.Value(0));

  useLayoutEffect(() => {
    if (!dragging) {
      offset.setValue(0);
      return;
    }
    const animation = Animated.timing(offset, {
      toValue: shift, duration: 120, useNativeDriver: Platform.OS !== 'web', isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [dragging, offset, shift]);

  return (
    <Animated.View onLayout={onLayout}
      style={[styles.row, dragOffset && local.dragging, { transform: [{ translateY: dragOffset ?? offset }] }]}>
      {children}
    </Animated.View>
  );
}

function DraggableProfile({ label, active, disabled, canMoveUp, canMoveDown, onNudge, children, ...callbacks }: {
  label: string; active: boolean; disabled: boolean; canMoveUp: boolean; canMoveDown: boolean; children: ReactNode;
  onNudge: (delta: number) => void; onStart: () => void; onMove: (delta: number) => void;
  onDrop: () => void; onCancel: () => void;
}) {
  const handlers = useRef({ disabled, ...callbacks });
  handlers.current = { disabled, ...callbacks };
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => !handlers.current.disabled,
    onPanResponderGrant: () => handlers.current.onStart(),
    onPanResponderMove: (_, gesture) => handlers.current.onMove(gesture.dy),
    onPanResponderRelease: () => handlers.current.onDrop(),
    onPanResponderTerminationRequest: () => false,
    onPanResponderTerminate: () => handlers.current.onCancel(),
  }), []);

  // React Native Web supports browser drag styles that native ViewStyle omits.
  const webStyle = Platform.OS === 'web'
    ? { touchAction: 'none', userSelect: 'none', cursor: active ? 'grabbing' : 'grab' } as unknown as ViewStyle
    : undefined;

  const onKeyDown: ComponentProps<typeof View>['onKeyDown'] = (event) => {
    const { key } = event.nativeEvent;
    if (key !== 'ArrowUp' && key !== 'ArrowDown') return;
    event.preventDefault();
    if (!disabled) onNudge(key === 'ArrowUp' ? -1 : 1);
  };
  const webKeyboard = Platform.OS === 'web' ? { 'aria-keyshortcuts': 'ArrowUp ArrowDown', onKeyDown } : undefined;
  const actions = [
    ...(canMoveUp ? [{ name: 'moveUp', label: 'Move up' }] : []),
    ...(canMoveDown ? [{ name: 'moveDown', label: 'Move down' }] : []),
  ];

  return (
    <View {...responder.panHandlers} {...webKeyboard} accessible accessibilityLabel={label}
      tabIndex={disabled ? -1 : 0} accessibilityActions={disabled ? [] : actions}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'moveUp') onNudge(-1);
        if (nativeEvent.actionName === 'moveDown') onNudge(1);
      }}
      style={[styles.row, styles.grow, local.profile, webStyle]}>
      {children}
    </View>
  );
}

const local = StyleSheet.create({
  lineup: { gap: rowGap },
  profile: { minHeight: 44 },
  position: { minWidth: 24, fontVariant: ['tabular-nums'] },
  dragging: { zIndex: 1, backgroundColor: colors.selectedSurface, borderRadius: 8 },
});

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
    <Card compact>
      <Disclosure title="Household lineup" compact>
        <Text style={styles.small}>Chores using the household rotation follow this order.</Text>
        <RotationOrder draggable members={draft?.members ?? lineup.members} busy={busy} onChange={overview.member.is_admin ? members => {
          setDraft({ members, lineup_revision: draft?.lineup_revision ?? lineup.lineup_revision });
          setError('');
        } : undefined} />
        {error ? <Notice message={error} error /> : null}
        {overview.member.is_admin && <Button title="Save lineup" onPress={save} busy={busy} disabled={!draft} />}
      </Disclosure>
    </Card>
  );
}
