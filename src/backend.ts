import 'react-native-url-polyfill/auto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient, FunctionsHttpError, isAuthRetryableFetchError, processLock } from '@supabase/supabase-js';
import type { Assignment, Chore, ChoreConfiguration, HistoryCursor, Lineup, Overview, ReminderPreference, Vote } from './models';
import type { Proof } from './proof';
import { removeLegacySessions, sessionStorage } from './session-storage';

export type BackendMode = 'household' | 'review';
const modeKey = 'chores.backend-mode';

function clientFor(mode: BackendMode, url = '', key = '') {
  if (!/^https?:\/\//.test(url) || !key) return null;
  return createClient(url, key, {
    auth: {
      storage: sessionStorage,
      storageKey: 'chores.auth.' + mode,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
      lock: processLock,
    },
  });
}

const householdUrl = process.env.EXPO_PUBLIC_SUPABASE_URL?.replace(/\/$/, '');
const reviewUrl = process.env.EXPO_PUBLIC_REVIEW_SUPABASE_URL?.replace(/\/$/, '');
const backends = {
  household: clientFor('household', householdUrl, process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY),
  review: reviewUrl === householdUrl ? null : clientFor('review', reviewUrl, process.env.EXPO_PUBLIC_REVIEW_SUPABASE_PUBLISHABLE_KEY),
};
export let supabase = backends.household;
export const reviewAvailable = backends.review !== null;

export async function restoreBackendMode(): Promise<BackendMode> {
  await removeLegacySessions();
  const saved = await AsyncStorage.getItem(modeKey);
  const mode = saved === 'review' && reviewAvailable ? 'review' : 'household';
  supabase = backends[mode];
  return mode;
}

export async function selectBackendMode(mode: BackendMode) {
  await AsyncStorage.setItem(modeKey, mode);
  supabase = backends[mode];
}

function apiClient() {
  if (!supabase) throw new Error('Connect the app to Supabase first.');
  return supabase;
}

export async function signIn(email: string, password: string) {
  const { error } = await apiClient().auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw error;
}

export async function signOut() {
  const { error } = await apiClient().auth.signOut({ scope: 'local' });
  // Local scope clears the device session even if Supabase can't revoke it remotely.
  if (error && !isAuthRetryableFetchError(error)) throw error;
}

export async function loadOverview() {
  const { data, error } = await apiClient().rpc('chore_overview');
  if (error) throw error;
  return data as Overview;
}

export async function loadHistory(cursor: HistoryCursor | null) {
  const { data, error } = await apiClient().rpc('chore_history', {
    p_before_completed_at: cursor?.completed_at ?? null,
    p_before_id: cursor?.id ?? null,
  });
  if (error) throw error;
  return data as { items: Assignment[]; next_cursor: HistoryCursor | null };
}

export async function loadAssignment(id: string) {
  const { data, error } = await apiClient().rpc('chore_assignment', { p_assignment_id: id });
  if (error) throw error;
  if (!data) throw new Error('This chore is unavailable.');
  return data as Assignment;
}

export async function saveLineup(memberIds: string[], expectedRevision: number) {
  const { data, error } = await apiClient().rpc('chore_save_lineup', {
    p_member_ids: memberIds, p_expected_revision: expectedRevision,
  });
  if (error) throw error;
  return data as Lineup;
}

export async function createChore(settings: ChoreConfiguration, firstMemberId: string) {
  const { data, error } = await apiClient().rpc('chore_create', { p_settings: settings, p_first_member_id: firstMemberId });
  if (error) throw error;
  return data as Chore;
}

export async function updateChore(id: string, settings: ChoreConfiguration, expectedRevision: number) {
  const { data, error } = await apiClient().rpc('chore_update', {
    p_chore_id: id, p_settings: settings, p_expected_revision: expectedRevision,
  });
  if (error) throw error;
  return data as Chore;
}

export async function archiveChore(id: string, expectedRevision: number) {
  const { error } = await apiClient().rpc('chore_archive', { p_chore_id: id, p_expected_revision: expectedRevision });
  if (error) throw error;
}

export async function setFirstAssignee(id: string, memberId: string) {
  const { error } = await apiClient().rpc('chore_start', { p_chore_id: id, p_first_member_id: memberId });
  if (error) throw error;
}

export async function saveReminder(preference: ReminderPreference) {
  const { data, error } = await apiClient().rpc('chore_save_preferences', {
    p_chore_id: preference.chore_id,
    p_preferred_time: preference.uses_default_time ? null : preference.preferred_time,
    p_repeat_minutes: preference.repeat_minutes,
    p_muted: preference.muted,
  });
  if (error) throw error;
  return data as ReminderPreference;
}

export async function finishChore(assignmentId: string) {
  const { error } = await apiClient().rpc('chore_finish', { p_assignment_id: assignmentId });
  if (error) throw error;
}

export async function voteOnProof(proofId: string, decision: Vote) {
  const { error } = await apiClient().rpc('chore_vote', { p_proof_id: proofId, p_decision: decision });
  if (error) throw error;
}

export async function submitPhoto(assignmentId: string, { uploadId, base64 }: Proof) {
  const { data, error } = await apiClient().functions.invoke<Assignment>('submit-photo', { body: { assignmentId, uploadId, photo: base64 } });
  if (error instanceof FunctionsHttpError) {
    const body = await error.context.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? 'Your photo could not be saved. Please try again.');
  }
  if (error) throw error;
  if (!data) throw new Error('Your upload could not be confirmed. Please try again.');
  return data;
}

export async function loadPhoto(proofId: string) {
  const { data, error } = await apiClient().rpc('chore_photo', { p_proof_id: proofId });
  if (error) throw error;
  return typeof data === 'string' ? 'data:image/jpeg;base64,' + data.replace(/\s/g, '') : null;
}

export async function registerDevice(token: string) {
  const { error } = await apiClient().rpc('chore_register_device', { p_token: token });
  if (error) throw error;
}

export async function registerWebDevice(memberId: string, endpoint: string, p256dh: string, auth: string) {
  const { data, error } = await apiClient().rpc('chore_register_web_device', {
    p_member_id: memberId, p_endpoint: endpoint, p_p256dh: p256dh, p_auth: auth,
  });
  if (error) throw error;
  if (typeof data !== 'string') throw new Error('Web push registration could not be confirmed.');
  return data;
}

export async function unregisterDevice(token: string, signal?: AbortSignal) {
  const request = apiClient().rpc('chore_unregister_device', { p_token: token });
  const { error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw error;
}
