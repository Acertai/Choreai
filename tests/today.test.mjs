import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeHistory, todayActivity } from '../src/models.ts';

function turn(id, day, completed_at) {
  return {
    id, day, completed_at, title: 'Kitchen', instructions: '',
    assignee_id: 'member', assignee_name: 'Member', first_reminder_at: '2026-12-06T16:00:00Z',
    photo_available: false, photo_expires_at: null,
    actions: { can_vote: false, can_submit_photo: false, can_mark_done: false },
  };
}

test('Today shows the server’s Phoenix completions and counts them independently of History', () => {
  const overdue = turn('overdue', '2026-12-05', '2026-12-07T01:00:00Z');
  const today = turn('today', '2026-12-06', '2026-12-06T17:00:00Z');
  const open = turn('open', '2026-12-05', null);

  const result = todayActivity({
    today: '2026-12-06', time_zone: 'America/Phoenix',
    assignments: [open], today_completions: [overdue, today], today_completed_count: 2,
    member: { id: 'member', name: 'Member', is_admin: true }, members: [], chores: [],
  });

  assert.deepEqual(result.assignments.map(({ id }) => id), ['open', 'overdue', 'today']);
  assert.equal(result.completedCount, 2);
  assert.equal(todayActivity({
    ...result, assignments: [], today_completions: [today], today_completed_count: 53,
    today: '2026-12-06', time_zone: 'America/Phoenix',
    member: { id: 'member', name: 'Member', is_admin: true }, members: [], chores: [],
  }).completedCount, 53);
});

test('Today lists every completion returned for the household day', () => {
  const today_completions = Array.from({ length: 50 }, (_, i) => turn(String(i), '2026-12-05', '2026-12-06T17:00:00Z'));

  const result = todayActivity({
    today: '2026-12-06', time_zone: 'America/Phoenix',
    assignments: [], today_completions, today_completed_count: 50,
    member: { id: 'member', name: 'Member', is_admin: true }, members: [], chores: [],
  });

  assert.equal(result.completedCount, 50);
  assert.equal(result.assignments.length, 50);
});

test('a History page appends unseen turns and keeps the first page in place', () => {
  const first = [turn('a', '2026-12-06', '2026-12-07T02:00:00Z'), turn('b', '2026-12-06', '2026-12-07T02:00:00Z')];
  const page = [first[1], turn('c', '2026-12-05', '2026-12-06T02:00:00Z')];
  assert.deepEqual(mergeHistory(first, page).map(({ id }) => id), ['a', 'b', 'c']);
});
