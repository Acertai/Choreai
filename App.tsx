import type { Session } from '@supabase/supabase-js';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo, ActivityIndicator, Alert, Animated, AppState, BackHandler, Image, KeyboardAvoidingView, Linking,
  Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, useWindowDimensions, View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import {
  loadHistory, loadOverview, restoreBackendMode, reviewAvailable, selectBackendMode, signIn, signOut, supabase, type BackendMode,
} from './src/backend';
import { ChoreSettings } from './src/ChoreSettings';
import { ChoreDetail } from './src/ChoreDetail';
import { ReminderSettings } from './src/ReminderSettings';
import { RotationSettings } from './src/RotationSettings';
import { signOutOfDevice } from './src/device-sign-out';
import {
  calendarDate, calendarWeek, choreDate, groupAssignmentsByDay, groupHistory, householdTime, mergeHistory,
  messageOf, overviewWithReminder, relativeDayLabel, statusOf, todayActivity,
  type Assignment, type Chore, type HistoryCursor, type Overview, type ReminderPreference,
} from './src/models';
import {
  disableReminders, enableReminders, remindersEnabled, syncReminderToken, watchReminderTaps,
} from './src/native-notifications';
import { Button, Card, Disclosure, Field, Icon, Notice, colors, styles, type IconName } from './src/ui';
import { Analytics } from '@vercel/analytics/react';

type Tab = 'Today' | 'History' | 'Settings';

const tabs: { label: Tab; icon: IconName }[] = [
  { label: 'Today', icon: 'home' },
  { label: 'History', icon: 'clock' },
  { label: 'Settings', icon: 'settings' },
];
const privacyUrl = process.env.EXPO_PUBLIC_PRIVACY_URL ?? '';

function PrivacyLink() {
  if (!privacyUrl.startsWith('https://')) return null;
  return (
    <Button title="Privacy policy" icon="shield" secondary onPress={() => {
      Linking.openURL(privacyUrl).catch(() => Alert.alert('Could not open the privacy policy'));
    }} />
  );
}

function Brand() {
  return (
    <View style={styles.row}>
      <Image source={require('./assets/icon.png')} style={local.logo} accessible={false} />
      <Text style={local.brand}>ChoreAI</Text>
    </View>
  );
}

function SignIn({ mode, switchMode }: { mode: BackendMode; switchMode: (mode: BackendMode) => Promise<void> }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    if (!email.trim() || !password) return setError('Enter your household email and password.');
    setError('');
    setBusy(true);
    try {
      await signIn(email, password);
    } catch {
      setError('Sign-in failed. Check your household email and password, then try again.');
      setBusy(false);
    }
  }

  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, local.signIn]}>
      <Brand />
      <Text accessibilityRole="header" style={styles.display}>{mode === 'review' ? 'Review sign-in' : 'Sign in'}</Text>
      {supabase ? (
        <Card>
          <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address"
            autoComplete="email" autoCapitalize="none" autoCorrect={false} />
          <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry
            autoComplete="current-password" onSubmitEditing={busy ? undefined : submit} />
          {error ? <Notice message={error} error /> : null}
          <Button title="Sign in" onPress={submit} busy={busy} />
        </Card>
      ) : <Notice message="The app needs its household Supabase configuration before you can sign in." />}
      {reviewAvailable && (
        <Button title={mode === 'review' ? 'Use household account' : 'Use review account'} secondary disabled={busy}
          onPress={() => {
            setBusy(true);
            switchMode(mode === 'review' ? 'household' : 'review').catch((failure) => {
              setError(messageOf(failure));
              setBusy(false);
            });
          }} />
      )}
      {Platform.OS === 'web' && !window.matchMedia('(display-mode: standalone)').matches && (
        <Notice message="Install ChoreAI from your browser menu. On iPhone, open Safari and choose Add to Home Screen." />
      )}
      <PrivacyLink />
    </ScrollView>
  );
}

function AssignmentRow({ assignment, overview, open, showDate = true }: {
  assignment: Assignment; overview: Overview; open: () => void; showDate?: boolean;
}) {
  const status = statusOf(assignment, overview.today);
  const context = assignment.completed_at ? householdTime(assignment.completed_at, overview.time_zone, true)
    : choreDate(assignment, overview.today, overview.time_zone, { month: 'short', day: 'numeric' });

  const attention = status === 'Overdue' || status === 'New photo needed';
  const showStatus = attention || status === 'Awaiting approval';

  return (
    <Pressable testID="chore-row" accessibilityRole="button" onPress={open} style={({ pressed }) => [local.assignment, !showDate && local.agendaAssignment, pressed && local.pressed]}>
      <View style={styles.grow}>
        <Text style={styles.cardTitle}>{assignment.title}</Text>
        <Text style={styles.small}>{assignment.assignee_id === overview.member.id ? 'You' : assignment.assignee_name}</Text>
      </View>
      <View style={local.assignmentMeta}>
        {showDate && <Text style={styles.small}>{context}</Text>}
        {showStatus && (
          <View style={[local.statusBadge, attention ? local.attentionBadge : local.reviewBadge]}>
            <Text style={[local.statusText, attention ? local.attentionText : local.reviewText]}>{status}</Text>
          </View>
        )}
      </View>
      <Icon name="chevron-right" size={16} />
    </Pressable>
  );
}

function AssignmentList({ title, items, empty, overview, open }: {
  title: string; items: Assignment[]; empty?: string; overview: Overview; open: (id: string) => void;
}) {
  return (
    <View style={local.listSection}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>{title}</Text>
      {items.length ? (
        <View style={local.listSurface}>
          {items.map((assignment, index) => (
            <View key={assignment.id} style={index > 0 && local.listDivider}>
              <AssignmentRow assignment={assignment} overview={overview} open={() => open(assignment.id)} />
            </View>
          ))}
        </View>
      ) : <Text style={styles.small}>{empty}</Text>}
    </View>
  );
}

function Today({ overview, open, refresh, refreshing }: {
  overview: Overview; open: (id: string) => void; refresh: () => void; refreshing: boolean;
}) {
  const { todo, upcoming, pendingReviews } = todayActivity(overview);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const week = calendarWeek(overview.today);
  const selectedDay = selectedDate && week.includes(selectedDate) ? selectedDate : overview.today;
  const onToday = selectedDay === overview.today;
  const openByDay = groupAssignmentsByDay([...todo, ...upcoming], overview.time_zone);
  const upcomingByDay = groupAssignmentsByDay(upcoming, overview.time_zone);
  const upcomingDays = [...upcomingByDay.keys()].sort();

  return (
    <>
      <View style={local.todayHeader}>
        <View style={styles.row}>
          <View style={styles.grow}>
            <Text accessibilityRole="header" style={local.todayTitle}>Today</Text>
            <Text style={local.todayDate}>
              {calendarDate(overview.today, { weekday: 'long', month: 'long', day: 'numeric' })}
            </Text>
          </View>
          <Pressable testID="refresh-control" style={[local.refresh, Platform.OS !== 'web' && local.controlSurface]} accessibilityRole="button"
            accessibilityLabel="Refresh chores" accessibilityState={{ busy: refreshing, disabled: refreshing }}
            disabled={refreshing} onPress={refresh}>
            {refreshing ? <ActivityIndicator color={colors.accent} /> : <Icon name="refresh-cw" size={18} color={colors.textPrimary} />}
          </Pressable>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} testID="day-strip" style={[local.weekFrame, Platform.OS !== 'web' && local.controlSurface]}
          contentContainerStyle={local.week} accessibilityLabel="Week starting Monday">
          {week.map(day => {
            const selected = day === selectedDay;
            const hasChore = openByDay.has(day);
            return (
              <Pressable key={day} testID="calendar-day" accessibilityRole="button" aria-pressed={selected}
                accessibilityLabel={calendarDate(day, { weekday: 'long', month: 'long', day: 'numeric' })}
                onPress={() => setSelectedDate(day === overview.today ? null : day)} style={[local.dayCell, selected && local.selectedDay]}>
                <Text style={[local.dayName, selected && local.selectedDayText]}>
                  {calendarDate(day, { weekday: 'short' })}
                </Text>
                <Text style={[local.dayNumber, selected && local.selectedDayText]}>{Number(day.slice(-2))}</Text>
                <View style={[local.dayMark, hasChore && (selected ? local.selectedDayMark : local.filledDayMark)]} />
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
      {onToday && pendingReviews.length > 0 && <AssignmentList title="Review requests" items={pendingReviews} overview={overview} open={open} />}
      <AssignmentList title={onToday ? 'To do' : calendarDate(selectedDay, { weekday: 'long', month: 'short', day: 'numeric' })}
        items={onToday ? todo : openByDay.get(selectedDay) ?? []} empty={onToday ? "No open chores." : "No chores on this day."} overview={overview} open={open} />
      {onToday && (
        <View style={local.agendaSection}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>Upcoming</Text>
          {upcomingDays.length ? upcomingDays.map(day => (
            <View key={day} style={local.agendaGroup}>
              <View testID="schedule-tile" style={local.dateMarker}>
                <Text style={local.dateMarkerDay}>{Number(day.slice(-2))}</Text>
                <Text style={local.dateMarkerMonth}>{calendarDate(day, { month: 'short' })}</Text>
              </View>
              <View style={local.agendaGroupBody}>
                <Text style={local.agendaDayTitle}>{relativeDayLabel(day, overview.today, { weekday: 'long' })}</Text>
                {upcomingByDay.get(day)?.map((item, index) => (
                  <View key={item.id} style={index > 0 && local.listDivider}>
                    <AssignmentRow assignment={item} overview={overview} showDate={false} open={() => open(item.id)} />
                  </View>
                ))}
              </View>
            </View>
          )) : <Text style={styles.small}>No upcoming chores.</Text>}
        </View>
      )}
    </>
  );
}

function Settings({
  overview, refresh, onReminderSaved, onSignOut,
}: {
  overview: Overview; refresh: () => Promise<void>; onReminderSaved: (saved: ReminderPreference) => void;
  onSignOut: () => Promise<void>;
}) {
  const [editor, setEditor] = useState<{ chore?: Chore; startOnly?: boolean } | null>(null);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<'reminders' | 'signout' | null>(null);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const check = () => remindersEnabled(overview.member.id).then((value) => {
      if (active) setEnabled(value);
    }).catch((failure) => {
      if (active) setError(messageOf(failure));
    });
    void check();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void check();
    });
    return () => { active = false; subscription.remove(); };
  }, [overview.member.id]);

  async function toggleReminders(next: boolean) {
    if (busy || next === enabled) return;
    setBusy('reminders');
    setError('');
    setDenied(false);
    try {
      if (next) {
        const connected = await enableReminders(overview.member.id);
        setEnabled(connected);
        setDenied(!connected);
      } else {
        await disableReminders(overview.member.id);
        setEnabled(false);
      }
    } catch (failure) {
      setError(messageOf(failure));
      await remindersEnabled(overview.member.id).then(setEnabled).catch(() => {});
    } finally {
      setBusy(null);
    }
  }

  async function leave() {
    setBusy('signout');
    setError('');
    try {
      await onSignOut();
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(null);
    }
  }

  if (editor && overview.member.is_admin) {
    const chore = editor.chore ? overview.chores.find((item) => item.id === editor.chore?.id) ?? editor.chore : undefined;
    return <ChoreSettings chore={chore} startOnly={editor.startOnly} overview={overview}
      close={() => setEditor(null)} refresh={refresh} />;
  }

  return (
    <>
      <View>
        <Text accessibilityRole="header" style={styles.display}>Settings</Text>
        <Text style={styles.small}>{overview.member.name}, {overview.member.is_admin ? 'household admin' : 'household member'}</Text>
      </View>
      <Card compact>
        <Disclosure title="Reminders" compact>
          <View style={[styles.row, local.deviceRow]}>
            <Text style={[styles.label, styles.grow]}>Device notifications</Text>
            <Switch accessibilityLabel="Device notifications" value={enabled === true}
              disabled={busy !== null || (enabled === null && !error)} onValueChange={toggleReminders} />
          </View>
          {Platform.OS === 'web' && denied &&
            <Notice message="Allow notifications in your browser or phone settings." />}
          {Platform.OS !== 'web' && (enabled || denied) && <Button title="Open phone settings" onPress={() => {
            Linking.openSettings().catch((failure) => setError(messageOf(failure)));
          }} secondary />}
          <Text style={styles.small}>Muting chore reminders keeps photo review alerts on.</Text>
          <View>
            {overview.chores.map((chore) => {
              const preference = overview.preferences.find(({ chore_id }) => chore_id === chore.id);
              return preference ? (
                <View key={chore.id} style={local.settingsRow}>
                  <ReminderSettings title={chore.title} defaultTime={chore.default_reminder_time}
                    preference={preference} onSaved={onReminderSaved} />
                </View>
              ) : null;
            })}
          </View>
        </Disclosure>
      </Card>
      <Card compact>
        <Disclosure title="Household chores" compact>
          {overview.member.is_admin && (
            <Pressable accessibilityRole="button" onPress={() => setEditor({})}
              style={[local.textAction, local.newChoreAction]}>
              <Text style={local.actionLabel}>New chore</Text>
            </Pressable>
          )}
          <View>
            {overview.chores.map(chore => {
              const current = overview.assignments.find(turn => turn.chore_id === chore.id && !turn.completed_at);
              const order = chore.rotation_member_ids
                ? chore.rotation_member_ids.flatMap(id => overview.members.find(member => member.id === id) ?? [])
                : overview.members;
              const currentIndex = order.findIndex(member => member.id === current?.assignee_id);
              const next = current && order.length ? order[(currentIndex + 1) % order.length] : undefined;
              return (
                <View key={chore.id} style={local.settingsRow}>
                  <View style={[styles.row, local.choreSettingsRow]}>
                    <View style={styles.grow}>
                      <Text style={styles.cardTitle}>{chore.title}</Text>
                      {current ? <Text style={styles.small}>Assigned to {current.assignee_name}</Text>
                        : !chore.initialized ? <Text style={styles.small}>First assignee needed</Text> : null}
                      {next && <Text style={styles.small}>Next after this turn: {next.name}</Text>}
                    </View>
                    {overview.member.is_admin && (
                      <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${chore.title}`}
                        onPress={() => setEditor({ chore })} style={local.textAction}>
                        <Text style={local.actionLabel}>Edit</Text>
                      </Pressable>
                    )}
                  </View>
                  {overview.member.is_admin && !chore.initialized && (
                    <Button title={`Start ${chore.title}`} onPress={() => setEditor({ chore, startOnly: true })} />
                  )}
                </View>
              );
            })}
          </View>
        </Disclosure>
      </Card>
      <RotationSettings overview={overview} refresh={refresh} />
      <Text style={styles.small}>Photos are available for seven days after upload.</Text>
      <PrivacyLink />
      {error ? <Notice message={error} error /> : null}
      <Button title="Sign out" icon="log-out" onPress={leave} secondary busy={busy === 'signout'} disabled={busy === 'reminders'} />
    </>
  );
}

function History({ overview, open }: { overview: Overview; open: (id: string) => void }) {
  const [items, setItems] = useState<Assignment[]>([]);
  const [cursor, setCursor] = useState<HistoryCursor | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);

  const load = useCallback(async (before: HistoryCursor | null) => {
    const version = ++request.current;
    setBusy(true);
    setError('');
    try {
      const page = await loadHistory(before);
      if (version !== request.current) return;
      setItems((current) => before ? mergeHistory(current, page.items) : page.items);
      setCursor(page.next_cursor);
      setLoaded(true);
    } catch (failure) {
      if (version === request.current) setError(messageOf(failure));
    } finally {
      if (version === request.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load(null);
    return () => { request.current += 1; };
  }, [load]);

  return (
    <>
      <Text accessibilityRole="header" style={styles.display}>History</Text>
      {groupHistory(items, overview.today, overview.time_zone).map((group) => (
        <AssignmentList key={group.title} title={group.title} items={group.items} overview={overview} open={open} />
      ))}
      {!loaded && !error ? <ActivityIndicator color={colors.accent} accessibilityLabel="Loading history" /> : null}
      {loaded && items.length === 0 ? <Text style={styles.small}>No completed chores yet.</Text> : null}
      {error ? <Notice message={error} error /> : null}
      {error && !loaded ? <Button title="Try again" onPress={() => load(null)} /> : null}
      {cursor ? <Button title="Load earlier chores" onPress={() => load(cursor)} busy={busy} disabled={busy} /> : null}
    </>
  );
}

function Household({ userId }: { userId: string }) {
  const [overview, setOverview] = useState<Overview>();
  const [tab, setTab] = useState<Tab>('Today');
  const [assignmentId, setAssignmentId] = useState<string | null>(null);
  const [detailVersion, setDetailVersion] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const refreshVersion = useRef(0);
  const mounted = useRef(true);
  const signOutRequest = useRef<Promise<void> | null>(null);

  const refresh = useCallback(async () => {
    if (!mounted.current) return;
    const version = ++refreshVersion.current;
    setDetailVersion(version);
    setRefreshing(true);
    setError('');
    try {
      const latest = await loadOverview();
      if (version === refreshVersion.current) setOverview(latest);
    } catch (failure) {
      if (version === refreshVersion.current) setError(messageOf(failure));
    } finally {
      if (version === refreshVersion.current) setRefreshing(false);
    }
  }, []);

  function applyReminder(saved: ReminderPreference) {
    if (!mounted.current) return;
    setOverview((current) => current && overviewWithReminder(current, saved));
    void refresh();
  }

  const open = useCallback((id: string) => setAssignmentId(id), []);
  const close = useCallback(() => setAssignmentId(null), []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    void syncReminderToken(userId).catch(() => {});
    const unwatch = watchReminderTaps((id) => {
      open(id);
      void refresh();
    });
    const foreground = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void refresh();
        void syncReminderToken(userId).catch(() => {});
      }
    });
    return () => {
      mounted.current = false;
      ++refreshVersion.current;
      unwatch();
      foreground.remove();
    };
  }, [open, refresh, userId]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!assignmentId) return false;
      close();
      return true;
    });
    return () => subscription.remove();
  }, [close, assignmentId]);

  function leaveHousehold() {
    if (!signOutRequest.current) {
      signOutRequest.current = signOutOfDevice((signal) => disableReminders(userId, signal), signOut)
        .finally(() => { signOutRequest.current = null; });
    }
    return signOutRequest.current;
  }

  if (!overview) {
    return (
      <View style={styles.center}>
        <Brand />
        {error ? (
          <>
            <Notice message={error} error />
            <Button title="Try again" onPress={refresh} />
            <Button title="Sign out" secondary onPress={() => leaveHousehold().catch((failure) => setError(messageOf(failure)))} />
          </>
        ) : <ActivityIndicator color={colors.accent} accessibilityLabel="Loading household" />}
      </View>
    );
  }

  function openTab(next: Tab) {
    setTab(next);
    if (next === 'Today') void refresh();
  }

  return (
    <View style={styles.grow}>
      <ScrollView
        key={assignmentId ?? tab}
        testID="chore-page"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, !assignmentId && local.dockScrollSpace, !assignmentId && tab === 'Settings' && local.settingsContent]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} />}
      >
        {!assignmentId && error ? <Notice message={error} error /> : null}
        {assignmentId ? (
          <ChoreDetail assignmentId={assignmentId} today={overview.today} timeZone={overview.time_zone}
            memberId={overview.member.id} refreshVersion={detailVersion} onClose={close} refresh={refresh} />
        ) : tab === 'Today' ? (
          <Today overview={overview} open={open} refresh={refresh} refreshing={refreshing} />
        )
          : tab === 'History' ? <History key={detailVersion} overview={overview} open={open} />
          : <Settings overview={overview} refresh={refresh} onReminderSaved={applyReminder} onSignOut={leaveHousehold} />}
      </ScrollView>
      {!assignmentId && (
        <View style={local.dockPosition} pointerEvents="box-none">
          <View testID="chore-dock" style={[local.tabs, Platform.OS !== 'web' && local.nativeDock]} role="tablist">
            {Platform.OS === 'web'
              ? <View testID={`dock-selection-${tab.toLowerCase()}`} style={local.dockSelection} pointerEvents="none" />
              : <NativeTabIndicator tab={tab} />}
            {tabs.map(({ label, icon }) => (
              <Pressable key={label} testID="dock-tab" accessibilityRole="tab" aria-selected={tab === label}
                onPress={() => openTab(label)} style={local.tab}>
                <Icon name={icon} size={20} color={tab === label ? colors.onAccent : colors.dockText} />
                <Text style={[local.tabLabel, tab === label && local.selectedLabel]}>{label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

function NativeTabIndicator({ tab }: { tab: Tab }) {
  const index = tabs.findIndex(({ label }) => label === tab);
  const { width } = useWindowDimensions();
  const tabWidth = (Math.min(Math.min(width, 430) * .88, 370) - 8) / tabs.length;
  const [position] = useState(() => new Animated.Value(index));
  const [reduceMotion, setReduceMotion] = useState(true);

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (active) setReduceMotion(value);
    }).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => { active = false; subscription.remove(); };
  }, []);

  useEffect(() => {
    if (reduceMotion) {
      position.setValue(index);
      return;
    }
    const animation = Animated.timing(position, { toValue: index, duration: 260, useNativeDriver: true, isInteraction: false });
    animation.start();
    return () => animation.stop();
  }, [index, position, reduceMotion]);

  return <Animated.View pointerEvents="none" style={[local.dockSelection, {
    width: tabWidth, transform: [{ translateX: Animated.multiply(position, tabWidth) }],
  }]} />;
}

function ModeApp({ mode, switchMode }: { mode: BackendMode; switchMode: (mode: BackendMode) => Promise<void> }) {
  const [session, setSession] = useState<Session | null>(null);
  const [restoring, setRestoring] = useState(!!supabase);

  useEffect(() => {
    if (!supabase) return;
    const client = supabase;
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, current) => {
      setSession(current);
      setRestoring(false);
    });
    const updateRefresh = (state: typeof AppState.currentState) => {
      if (state === 'active') void client.auth.startAutoRefresh();
      else void client.auth.stopAutoRefresh();
    };
    updateRefresh(AppState.currentState);
    const state = AppState.addEventListener('change', updateRefresh);
    return () => {
      subscription.unsubscribe();
      state.remove();
      void client.auth.stopAutoRefresh();
    };
  }, []);

  if (restoring) return <View style={styles.center}><ActivityIndicator color={colors.accent} accessibilityLabel="Signing in" /></View>;
  return session ? <Household key={session.user.id} userId={session.user.id} /> : <SignIn mode={mode} switchMode={switchMode} />;
}

export default function App() {
  const [mode, setMode] = useState<BackendMode>();
  const [startError, setStartError] = useState('');

  const restore = useCallback(() => {
    setStartError('');
    void restoreBackendMode().then(setMode).catch(() => setStartError('Could not open app storage. Try again.'));
  }, []);

  useEffect(() => {
    restore();
  }, [restore]);

  async function switchMode(next: BackendMode) {
    await selectBackendMode(next);
    setMode(next);
  }

  return (
    <SafeAreaProvider>
      <View style={local.appBackground}>
        <SafeAreaView testID="phone-surface" style={[styles.screen, local.phoneSurface]}>
          <StatusBar style="dark" />
          <KeyboardAvoidingView style={styles.grow} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            {mode ? <ModeApp key={mode} mode={mode} switchMode={switchMode} /> : (
              <View style={styles.center}>
                {startError ? (
                  <>
                    <Notice error message={startError} />
                    <Button title="Try again" onPress={restore} />
                  </>
                ) : <ActivityIndicator color={colors.accent} accessibilityLabel="Loading" />}
              </View>
            )}
          </KeyboardAvoidingView>
        </SafeAreaView>
      </View>
      {Platform.OS === 'web' && <Analytics />}
    </SafeAreaProvider>
  );
}

const local = StyleSheet.create({
  appBackground: { flex: 1, backgroundColor: colors.neutralSurface },
  phoneSurface: { width: '100%', maxWidth: 430, alignSelf: 'center' },
  todayHeader: { paddingTop: 7, gap: 16 },
  todayTitle: { fontSize: 43, lineHeight: 49, letterSpacing: -1.9, color: colors.textPrimary, fontWeight: '700' },
  todayDate: { fontSize: 14, lineHeight: 20, color: colors.textSecondary },
  weekFrame: { flexGrow: 0, borderRadius: 20 },
  controlSurface: { backgroundColor: colors.surface },
  week: { flexGrow: 1, flexDirection: 'row', gap: 2, padding: 4 },
  dayCell: { flex: 1, minWidth: 44, minHeight: 60, alignItems: 'center', justifyContent: 'center', gap: 3, borderRadius: 14 },
  selectedDay: { backgroundColor: colors.accent },
  dayName: { fontSize: 11, fontWeight: '700', color: colors.textSecondary },
  dayNumber: { fontSize: 17, color: colors.textPrimary, fontWeight: '700', fontVariant: ['tabular-nums'] },
  selectedDayText: { color: colors.onAccent },
  dayMark: { width: 4, height: 4, borderRadius: 2 },
  filledDayMark: { backgroundColor: colors.accent },
  selectedDayMark: { backgroundColor: colors.onAccent },
  agendaSection: { gap: 10 },
  agendaGroup: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  dateMarker: { width: 48, minHeight: 54, alignSelf: 'center', alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.schedule },
  dateMarkerDay: { fontSize: 22, fontWeight: '700', color: colors.onSchedule, fontVariant: ['tabular-nums'] },
  dateMarkerMonth: { fontSize: 11, fontWeight: '600', color: colors.onSchedule },
  agendaGroupBody: { flex: 1, minWidth: 0, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.separator, borderRadius: 16 },
  agendaDayTitle: { color: colors.accent, fontSize: 13, lineHeight: 16, fontWeight: '600', paddingTop: 8, paddingHorizontal: 12 },
  agendaAssignment: { minHeight: 44, paddingHorizontal: 12, paddingTop: 2, paddingBottom: 4 },
  logo: { width: 37, height: 37, borderRadius: 11 },
  brand: { fontSize: 16, fontWeight: '800', letterSpacing: -0.3, color: colors.accent },
  signIn: { paddingTop: 55 },
  refresh: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  listSection: { gap: 8 },
  listSurface: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.separator, borderRadius: 16 },
  listDivider: { borderTopWidth: 1, borderColor: colors.separator },
  assignment: { minHeight: 60, flexDirection: 'row', gap: 12, alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10 },
  assignmentMeta: { alignItems: 'flex-end', flexShrink: 1, gap: 4 },
  pressed: { backgroundColor: colors.neutralSurface },
  deviceRow: { minHeight: 44 },
  statusBadge: { borderRadius: 6, paddingVertical: 2, paddingHorizontal: 6 },
  attentionBadge: { backgroundColor: colors.dangerSurface },
  reviewBadge: { backgroundColor: colors.reviewSurface },
  statusText: { fontSize: 11, lineHeight: 15, fontWeight: '700' },
  attentionText: { color: colors.danger },
  reviewText: { color: colors.reviewText },
  settingsContent: { paddingTop: 16, paddingBottom: 92, gap: 12 },
  settingsRow: { borderTopWidth: 1, borderColor: colors.separator },
  choreSettingsRow: { minHeight: 44 },
  textAction: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 4 },
  newChoreAction: { alignSelf: 'center' },
  actionLabel: { color: colors.accent, fontSize: 14, fontWeight: '700' },
  dockScrollSpace: { paddingBottom: 112 },
  dockPosition: { position: 'absolute', bottom: 14, left: 0, right: 0, alignItems: 'center' },
  tabs: { flexDirection: 'row', position: 'relative', width: '88%', maxWidth: 370, padding: 4, borderRadius: 28 },
  nativeDock: { backgroundColor: colors.dockSurface, shadowColor: colors.textPrimary,
    shadowOpacity: 0.22, shadowRadius: 12, elevation: 6 },
  dockSelection: { position: 'absolute', top: 4, bottom: 4, left: 4, borderRadius: 24, backgroundColor: colors.accent },
  tab: { paddingVertical: 7, minHeight: 50, alignItems: 'center', justifyContent: 'center', gap: 3, flex: 1, borderRadius: 24 },
  tabLabel: { fontSize: 11, color: colors.dockText, fontWeight: '600' },
  selectedLabel: { color: colors.onAccent, fontWeight: '700' },
});
