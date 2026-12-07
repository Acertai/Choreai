import 'react-native-url-polyfill/auto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient, FunctionsHttpError, isAuthRetryableFetchError, processLock } from '@supabase/supabase-js';
import { defaultReminderIntervalMinutes, type Assignment, type ChoreSchedule, type Overview } from './models';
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

export async function loadAssignment(id: string) {
  const { data, error } = await apiClient().rpc('chore_assignment', { p_assignment_id: id });
  if (error) throw error;
  if (!data) throw new Error('This chore is unavailable.');
  return data as Assignment;
}

export async function saveChore(chore: Omit<ChoreSchedule, 'id'> & { id?: string }) {
  const { error } = await apiClient().rpc('chore_save', {
    p_chore_id: chore.id ?? null,
    p_title: chore.title,
    p_instructions: chore.instructions,
    p_starts_on: chore.starts_on,
    p_first_reminder: chore.first_reminder,
    p_rotation_offset: chore.rotation_offset,
    p_reminder_interval_minutes: chore.reminder_interval_minutes ?? defaultReminderIntervalMinutes,
  });
  if (error) throw error;
}

export async function archiveChore(id: string) {
  const { error } = await apiClient().rpc('chore_archive', { p_chore_id: id });
  if (error) throw error;
}

export async function submitPhoto(assignmentId: string, photo: string) {
  const { data, error } = await apiClient().functions.invoke<Assignment>('submit-photo', { body: { assignmentId, photo } });
  if (error instanceof FunctionsHttpError) {
    const body = await error.context.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? 'Your photo could not be saved. Please try again.');
  }
  if (error) throw error;
  if (!data) throw new Error('Your upload could not be confirmed. Please try again.');
  return data;
}

export async function loadPhoto(id: string) {
  const { data, error } = await apiClient().rpc('chore_photo', { p_assignment_id: id });
  if (error) throw error;
  return typeof data === 'string' ? 'data:image/jpeg;base64,' + data.replace(/\s/g, '') : null;
}

export async function registerDevice(token: string) {
  const { error } = await apiClient().rpc('chore_register_device', { p_token: token });
  if (error) throw error;
}

export async function unregisterDevice(token: string, signal?: AbortSignal) {
  const request = apiClient().rpc('chore_unregister_device', { p_token: token });
  const { error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw error;
}
