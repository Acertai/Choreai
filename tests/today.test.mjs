import assert from 'node:assert/strict';
import test from 'node:test';
import { todayActivity } from '../src/models.ts';

function turn(id, day, completed_at) {
  return {
    id, day, completed_at, title: 'Kitchen', instructions: '',
    assignee_id: 'member', assignee_name: 'Member', first_reminder_at: '2026-12-06T16:00:00Z',
    photo_available: false, photo_expires_at: null,
  };
}

test('Today includes overdue completions by household date and counts each turn once', () => {
  const overdue = turn('overdue', '2026-12-05', '2026-12-07T01:00:00Z');
  const today = turn('today', '2026-12-06', '2026-12-06T17:00:00Z');
  const open = turn('open', '2026-12-05', null);
  const yesterday = turn('yesterday', '2026-12-05', '2026-12-06T06:59:59Z');

  const result = todayActivity({
    today: '2026-12-06', time_zone: 'America/Phoenix',
    assignments: [open, today], history: [overdue, today, yesterday],
    member: { id: 'member', name: 'Member', is_admin: true }, members: [], chores: [],
  });

  assert.deepEqual(result.assignments.map(({ id }) => id), ['open', 'today', 'overdue']);
  assert.equal(result.completedCount, 2);
  assert.equal(result.countIsLowerBound, false);
});

test('Today marks a potentially incomplete count when all 50 history results are from today', () => {
  const history = Array.from({ length: 50 }, (_, i) => turn(String(i), '2026-12-05', '2026-12-06T17:00:00Z'));

  const result = todayActivity({
    today: '2026-12-06', time_zone: 'America/Phoenix',
    assignments: [], history,
    member: { id: 'member', name: 'Member', is_admin: true }, members: [], chores: [],
  });

  assert.equal(result.completedCount, 50);
  assert.equal(result.countIsLowerBound, true);
});
