import type { Session } from '@supabase/supabase-js';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, AppState, BackHandler, Image, KeyboardAvoidingView, Linking,
  Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View,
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
  calendarDate, householdTime, mergeHistory, messageOf, overviewWithReminder, statusOf, todayActivity,
  type Assignment, type Chore, type HistoryCursor, type Overview, type ReminderPreference,
} from './src/models';
import {
  disableReminders, enableReminders, remindersEnabled, syncReminderToken, watchReminderTaps,
} from './src/native-notifications';
import { Button, Card, Empty, Field, Icon, Notice, colors, styles, type IconName } from './src/ui';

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

function AssignmentRow({ assignment, overview, open }: { assignment: Assignment; overview: Overview; open: () => void }) {
  const status = statusOf(assignment, overview.today);
  const date = calendarDate(assignment.day, { month: 'short', day: 'numeric' });
  const context = assignment.completed_at ? householdTime(assignment.completed_at, overview.time_zone, true) : date;

  return (
    <Pressable accessibilityRole="button" onPress={open} style={({ pressed }) => [local.assignment, pressed && local.pressed]}>
      <View style={[styles.iconWell, status === 'Overdue' && local.overdueWell]}>
        <Icon name={status === 'Done' ? 'check' : status === 'Overdue' ? 'clock' : 'clipboard'}
          color={status === 'Overdue' ? colors.clay : colors.green} size={19} />
      </View>
      <View style={styles.grow}>
        <Text style={styles.cardTitle}>{assignment.title}</Text>
        <Text style={styles.small}>{assignment.assignee_id === overview.member.id ? 'You' : assignment.assignee_name} · {context}</Text>
      </View>
      <View style={[local.pill, status === 'Overdue' && local.overdueWell]}>
        <Text style={[local.pillText, status === 'Overdue' && local.overdueText]}>{status}</Text>
      </View>
      <Icon name="chevron-right" size={17} />
    </Pressable>
  );
}

function Today({ overview, open }: { overview: Overview; open: (id: string) => void }) {
  const { assignments, completedCount, pendingReviews } = todayActivity(overview);
  const mine = assignments.filter((chore) => chore.assignee_id === overview.member.id && !chore.completed_at);
  const myOpenCount = mine.filter(({ actions }) => actions.can_submit_photo || actions.can_mark_done).length;
  const household = assignments.filter((chore) =>
    (chore.assignee_id !== overview.member.id || !!chore.completed_at) && !pendingReviews.includes(chore),
  );

  return (
    <>
      <Brand />
      <View style={local.heading}>
        <Text style={styles.paragraph}>{calendarDate(overview.today, { weekday: 'long', month: 'long', day: 'numeric' })}</Text>
        <Text accessibilityRole="header" style={styles.display}>Today</Text>
      </View>
      <View style={local.hero}>
        <View style={local.heroIcon}><Icon name="clipboard" size={23} color={colors.gold} /></View>
        <Text style={local.heroTitle}>{myOpenCount ? `You have ${myOpenCount} open ${myOpenCount === 1 ? 'chore' : 'chores'}` : pendingReviews.length ? (pendingReviews.length === 1 ? `Review ${pendingReviews[0].title}` : `${pendingReviews.length} photos need review`) : 'You’re all caught up'}</Text>
        <Text style={local.heroSubtitle}>{`${completedCount} completed by the household today`}</Text>
      </View>
      {pendingReviews.length > 0 && (
        <View style={styles.stack}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>Review requests</Text>
          {pendingReviews.map((assignment) => <AssignmentRow key={assignment.id} assignment={assignment} overview={overview} open={() => open(assignment.id)} />)}
        </View>
      )}
      {mine.length > 0 && (
        <View style={styles.stack}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>Your chores</Text>
          {mine.map((assignment) => <AssignmentRow key={assignment.id} assignment={assignment} overview={overview} open={() => open(assignment.id)} />)}
        </View>
      )}
      <View style={styles.stack}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>Household</Text>
        {household.length ? household.map((assignment) => (
          <AssignmentRow key={assignment.id} assignment={assignment} overview={overview} open={() => open(assignment.id)} />
        )) : (
          <Empty icon="users" title="No other chores to show" body="Assignments and completions for your household will appear here." />
        )}
      </View>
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

  async function enable() {
    setBusy('reminders');
    setError('');
    setDenied(false);
    try {
      const connected = await enableReminders(overview.member.id);
      setEnabled(connected);
      setDenied(!connected);
    } catch (failure) {
      setError(messageOf(failure));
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
      <Brand />
      <Text accessibilityRole="header" style={styles.display}>Settings</Text>
      <Card>
        <View style={styles.row}>
          <View style={styles.iconWell}><Icon name="user" /></View>
          <View style={styles.grow}>
            <Text style={styles.cardTitle}>{overview.member.name}</Text>
            <Text style={styles.small}>{overview.member.is_admin ? 'Household admin' : 'Household member'}</Text>
          </View>
        </View>
      </Card>
      <Card>
        <Text accessibilityRole="header" style={styles.sectionTitle}>Household chores</Text>
        {overview.member.is_admin && <Button title="New chore" icon="plus" onPress={() => setEditor({})} />}
        {overview.chores.map(chore => {
          const current = overview.assignments.find(turn => turn.chore_id === chore.id && !turn.completed_at);
          return <View key={chore.id} style={styles.stack}>
            <View>
              <Text style={styles.cardTitle}>{chore.title}</Text>
              <Text style={styles.small}>{current ? `Assigned to ${current.assignee_name}` :
                chore.initialized ? 'Rotation started' : 'First assignee needed'}</Text>
            </View>
            {overview.member.is_admin && <>
              <Button title={`Edit ${chore.title}`} secondary onPress={() => setEditor({ chore })} />
              {!chore.initialized && <Button title={`Start ${chore.title}`} onPress={() => setEditor({ chore, startOnly: true })} />}
            </>}
          </View>;
        })}
      </Card>
      <Card>
        <Text accessibilityRole="header" style={styles.sectionTitle}>Reminders</Text>
        <Text style={styles.paragraph}>Reminder times use {overview.time_zone}. Photo review alerts use this phone’s notification permission. Muting a chore leaves review alerts on. Review requests also appear on Today.</Text>
        {enabled ? <Notice message="Reminders are enabled on this phone." /> : (
          <Button title="Enable reminders" icon="bell" onPress={enable}
            disabled={busy === 'signout' || enabled === null && !error} busy={busy === 'reminders'} />
        )}
        {Platform.OS === 'web' && denied &&
          <Notice message="Allow notifications in this browser or in your phone’s notification settings." />}
        {Platform.OS !== 'web' && (enabled || denied) && <Button title="Open phone settings" icon="settings" onPress={() => {
          Linking.openSettings().catch((failure) => setError(messageOf(failure)));
        }} secondary />}
      </Card>
      {overview.chores.map((chore) => {
        const preference = overview.preferences.find(({ chore_id }) => chore_id === chore.id);
        return preference ? <ReminderSettings key={chore.id} title={chore.title} defaultTime={chore.default_reminder_time} preference={preference} onSaved={onReminderSaved} /> : null;
      })}
      <RotationSettings overview={overview} refresh={refresh} />
      <Card>
        <Text accessibilityRole="header" style={styles.sectionTitle}>Photo retention</Text>
        <Text style={styles.paragraph}>Photo access ends seven days after upload. Completion history and votes stay available.</Text>
      </Card>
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
      <Brand />
      <Text accessibilityRole="header" style={styles.display}>History</Text>
      {items.map((assignment) => (
        <AssignmentRow key={assignment.id} assignment={assignment} overview={overview} open={() => open(assignment.id)} />
      ))}
      {!loaded && !error ? <ActivityIndicator color={colors.green} accessibilityLabel="Loading history" /> : null}
      {loaded && items.length === 0 ? <Empty icon="check-circle" title="No completed chores yet" body="Completed chore turns appear here." /> : null}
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
        ) : <ActivityIndicator color={colors.green} accessibilityLabel="Loading household" />}
      </View>
    );
  }

  return (
    <>
      <ScrollView
        key={assignmentId ?? tab}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.green} />}
      >
        {!assignmentId && error ? <Notice message={error} error /> : null}
        {assignmentId ? (
          <ChoreDetail assignmentId={assignmentId} today={overview.today} timeZone={overview.time_zone}
            memberId={overview.member.id} refreshVersion={detailVersion} onClose={close} refresh={refresh} />
        ) : tab === 'Today' ? (
          <>
            <Today overview={overview} open={open} />
            {Platform.OS === 'web' && <Button title="Refresh" onPress={refresh} busy={refreshing} secondary />}
          </>
        )
          : tab === 'History' ? <History key={detailVersion} overview={overview} open={open} />
          : <Settings overview={overview} refresh={refresh} onReminderSaved={applyReminder} onSignOut={leaveHousehold} />}
      </ScrollView>
      {!assignmentId && (
        <View style={local.tabs}>
          {tabs.map(({ label, icon }) => (
            <Pressable key={label} accessibilityRole="tab" accessibilityState={{ selected: tab === label }}
              onPress={() => {
                setTab(label);
                if (label === 'Today') void refresh();
              }} style={[local.tab, tab === label && local.selectedTab]}>
              <Icon name={icon} size={21} color={tab === label ? colors.green : colors.muted} />
              <Text style={[local.tabLabel, tab === label && local.selectedLabel]}>{label}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </>
  );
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

  if (restoring) return <View style={styles.center}><ActivityIndicator color={colors.green} accessibilityLabel="Signing in" /></View>;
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
      <SafeAreaView style={styles.screen}>
        <StatusBar style="dark" />
        <KeyboardAvoidingView style={styles.grow} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          {mode ? <ModeApp key={mode} mode={mode} switchMode={switchMode} /> : (
            <View style={styles.center}>
              {startError ? (
                <>
                  <Notice error message={startError} />
                  <Button title="Try again" onPress={restore} />
                </>
              ) : <ActivityIndicator color={colors.green} accessibilityLabel="Loading" />}
            </View>
          )}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const local = StyleSheet.create({
  logo: { width: 37, height: 37, borderRadius: 11 },
  brand: { fontSize: 16, fontWeight: '800', letterSpacing: -0.3, color: colors.green },
  signIn: { paddingTop: 55 },
  heading: { gap: 4 },
  hero: { borderRadius: 22, backgroundColor: colors.green, padding: 20, gap: 9, alignItems: 'flex-start' },
  heroIcon: { backgroundColor: '#376054', borderRadius: 12, width: 41, height: 41, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  heroTitle: { color: '#FEFFF7', fontSize: 25, fontWeight: '800', letterSpacing: -0.5 },
  heroSubtitle: { color: '#E4EEE6', fontSize: 14, lineHeight: 20 },
  assignment: { minHeight: 72, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12,
    borderRadius: 16, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.paper },
  pressed: { opacity: 0.69 },
  pill: { maxWidth: 116, backgroundColor: colors.paleGreen, borderRadius: 100, paddingHorizontal: 8, paddingVertical: 5 },
  pillText: { color: colors.green, fontSize: 12, fontWeight: '700' },
  overdueWell: { backgroundColor: colors.paleClay },
  overdueText: { color: colors.clay },
  tabs: { backgroundColor: colors.paper, borderTopWidth: 1, borderColor: colors.line, flexDirection: 'row',
    justifyContent: 'space-around', paddingVertical: 7, paddingHorizontal: 17, gap: 7 },
  tab: { paddingVertical: 7, alignItems: 'center', gap: 4, borderRadius: 12, flex: 1 },
  selectedTab: { backgroundColor: colors.paleGreen },
  tabLabel: { fontSize: 13, color: colors.muted, fontWeight: '600' },
  selectedLabel: { color: colors.green, fontWeight: '800' },
});
