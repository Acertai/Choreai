import assert from 'node:assert/strict';
import test from 'node:test';
import { currentPhoto, overviewWithReminder, photoExpiryWindow, reviewProofId, statusOf, todayActivity } from '../src/models.ts';

const today = '2026-12-07';

test('assignment labels follow server state before interpreting a late Kitchen date', () => {
  const oldKitchen = { timing_anchor: 'scheduled_date', day: '2026-12-05' };
  assert.equal(statusOf({ ...oldKitchen, status: 'awaiting_approval' }, today), 'Awaiting approval');
  assert.equal(statusOf({ ...oldKitchen, status: 'needs_photo' }, today), 'New photo needed');
  assert.equal(statusOf({ ...oldKitchen, status: 'open' }, today), 'Overdue');
  assert.equal(statusOf({ ...oldKitchen, status: 'scheduled' }, today), 'Scheduled');
  assert.equal(statusOf({ ...oldKitchen, status: 'complete' }, today), 'Done');
  assert.equal(statusOf({ ...oldKitchen, timing_anchor: 'completion_date', status: 'open' }, today), 'Open');
});

test('a vote and the visible image belong to the currently eligible submission, including outside a custom rotation', () => {
  const proof = { id: 'first-upload', viewer_vote: null };
  const review = { timing_anchor: 'scheduled_date', status: 'awaiting_approval', proof, photo_available: true, actions: { can_vote: true } };
  const photo = { proofId: proof.id, uri: 'data:image/jpeg;base64,first' };
  assert.equal(reviewProofId(review), 'first-upload');
  assert.equal(currentPhoto(review, photo), photo.uri);

  const voted = { ...review, actions: { can_vote: false }, proof: { ...proof, viewer_vote: 'reject' } };
  assert.equal(reviewProofId(voted), null);
  assert.equal(reviewProofId({ ...review, timing_anchor: 'completion_date' }), 'first-upload');
  assert.equal(currentPhoto({ ...review, photo_available: false }, photo), null);

  const replacement = { ...review, proof: { id: 'new-upload', viewer_vote: null } };
  assert.equal(reviewProofId(replacement), 'new-upload');
  assert.equal(currentPhoto(replacement, photo), null);
});

test('Today surfaces an outstanding peer review and counts only actual Phoenix completions', () => {
  const pendingKitchen = {
    id: 'kitchen', timing_anchor: 'scheduled_date', day: '2026-12-06', status: 'awaiting_approval',
    assignee_id: 'cook', completed_at: null, proof: { id: 'proof' }, actions: { can_vote: true },
  };
  const completedTrash = {
    id: 'trash', timing_anchor: 'completion_date', day: '2026-12-02', status: 'complete',
    assignee_id: 'other', completed_at: '2026-12-08T06:59:59Z',
  };
  const overview = {
    today, time_zone: 'America/Phoenix', member: { id: 'reviewer' },
    assignments: [pendingKitchen], today_completions: [completedTrash], today_completed_count: 1,
  };
  assert.deepEqual(todayActivity(overview).pendingReviews.map(({ id }) => id), ['kitchen']);
  assert.equal(todayActivity(overview).completedCount, 1);
  assert.deepEqual(todayActivity({
    ...overview, assignments: [{ ...pendingKitchen, actions: { can_vote: false } }],
  }).pendingReviews, []);
});

test('photo expiry uses the elapsed time from the assignment request despite a skewed wall clock', () => {
  const photo = { photo_available: true, photo_remaining_ms: 300, photo_expires_at: '2026-12-07T10:00:00Z' };
  assert.deepEqual(photoExpiryWindow(photo, 1000, 1100), { hideAt: 1300, refreshAt: 1401 });
  assert.deepEqual(photoExpiryWindow(photo, 1000, 1500), { hideAt: 1300, refreshAt: 1801 });
  assert.equal(photoExpiryWindow({ ...photo, photo_available: false }, 1000, 1100), null);
});

test('a saved reminder replaces a newer snapshot’s copy of the old preference', () => {
  const kitchen = { chore_id: 'aa', uses_default_time: false, preferred_time: '07:00:00', repeat_minutes: null, muted: false };
  const trash = { chore_id: 'bb', uses_default_time: true, preferred_time: '09:00:00', repeat_minutes: null, muted: false };
  const refreshed = { preferences: [{ ...kitchen }, trash] };
  const saved = { ...kitchen, preferred_time: '07:30:00', repeat_minutes: 30, muted: true };
  assert.deepEqual(overviewWithReminder(refreshed, saved).preferences, [saved, trash]);
  assert.deepEqual(refreshed.preferences, [kitchen, trash]);
});
