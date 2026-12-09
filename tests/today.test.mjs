import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarWeek, choreDate, groupAssignmentsByDay, groupHistory, mergeHistory, todayActivity } from '../src/models.ts';

function turn(id, day, completed_at) {
  return {
    id, day, completed_at, status: completed_at ? 'complete' : 'open', title: 'Kitchen', instructions: '',
    assignee_id: 'member', assignee_name: 'Member', first_reminder_at: '2026-12-06T16:00:00Z',
    photo_available: false, photo_expires_at: null,
    actions: { can_vote: false, can_submit_photo: false, can_mark_done: false },
  };
}

test('Today separates open and scheduled chores, and excludes completed chores while keeping reviews visible', () => {
  const overdue = turn('overdue', '2026-12-05', null);
  const open = turn('open', '2026-12-06', null);
  const scheduled = { ...turn('scheduled', '2026-12-06', null), status: 'scheduled' };
  const review = {
    ...turn('review', '2026-12-06', null), status: 'awaiting_approval',
    proof: { id: 'proof' }, actions: { can_vote: true },
  };
  const completed = turn('completed', '2026-12-05', '2026-12-07T01:00:00Z');

  const result = todayActivity({
    assignments: [scheduled, overdue, open, review, completed],
  });

  assert.deepEqual(result.todo.map(({ id }) => id), ['overdue', 'open']);
  assert.deepEqual(result.upcoming.map(({ id }) => id), ['scheduled']);
  assert.deepEqual(result.pendingReviews.map(({ id }) => id), ['review']);
});

test('chore dates use nearby calendar labels and put scheduled chores on their household opening day', () => {
  const today = '2026-12-31';
  const label = (assignment) => choreDate(assignment, today, 'America/Phoenix', { month: 'short', day: 'numeric' });

  assert.equal(label(turn('today', today, null)), 'Today');
  assert.equal(label(turn('yesterday', '2026-12-30', null)), 'Yesterday');
  assert.equal(label({
    ...turn('future', today, null), status: 'scheduled', opens_at: '2027-01-02T04:00:00Z',
  }), 'Tomorrow');
  assert.equal(label(turn('later', '2027-01-02', null)), 'Jan 2');
});

test('the week starts Monday across a year boundary and groups chores by their Phoenix day', () => {
  assert.deepEqual(calendarWeek('2027-01-01'), [
    '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
  ]);

  const scheduled = { ...turn('scheduled', '2026-12-31', null), status: 'scheduled', opens_at: '2027-01-02T06:59:59Z' };
  const nextDay = { ...scheduled, id: 'next-day', opens_at: '2027-01-02T07:00:00Z' };
  const open = turn('open', '2027-01-01', null);
  const groups = groupAssignmentsByDay([scheduled, nextDay, open], 'America/Phoenix');

  assert.deepEqual(groups.get('2027-01-01'), [scheduled, open]);
  assert.deepEqual(groups.get('2027-01-02'), [nextDay]);
});

test('History groups by the household completion date across Phoenix midnight', () => {
  const today = turn('today', '2026-12-05', '2026-12-07T06:59:59Z');
  const midnight = turn('midnight', '2026-12-05', '2026-12-06T07:00:00Z');
  const earlier = turn('earlier', '2026-12-05', '2026-12-06T06:59:59Z');

  const groups = groupHistory([today, midnight, earlier], '2026-12-06', 'America/Phoenix');

  assert.deepEqual(groups, [
    { title: 'Today', items: [today, midnight] },
    { title: 'Earlier', items: [earlier] },
  ]);
});

test('a History page appends unseen turns and keeps the first page in place', () => {
  const first = [turn('a', '2026-12-06', '2026-12-07T02:00:00Z'), turn('b', '2026-12-06', '2026-12-07T02:00:00Z')];
  const page = [first[1], turn('c', '2026-12-05', '2026-12-06T02:00:00Z')];
  assert.deepEqual(mergeHistory(first, page).map(({ id }) => id), ['a', 'b', 'c']);
});
