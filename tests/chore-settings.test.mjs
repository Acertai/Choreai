import assert from 'node:assert/strict';
import test from 'node:test';
import { initialChoreDraft, configurationFromDraft } from '../src/chore-draft.ts';

const members = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

test('an admin can prepare a named chore with an ordered checklist and a custom subset', () => {
  const draft = {
    ...initialChoreDraft(), title: '  Porch ', instructions: 'Sweep the porch.', checklist: 'Steps\n\n Rail ',
    rotation_member_ids: ['c', 'a'], completion_mode: 'photo_with_approval', approvals_required: '2',
  };
  const settings = configurationFromDraft(draft, members);
  assert.equal(settings.title, 'Porch');
  assert.equal(settings.default_reminder_time, '07:00');
  assert.equal(settings.delay_days, 0);
  assert.equal(settings.opening_mode, 'at_handoff');
  assert.equal(settings.instructions, 'Sweep the porch.');
  assert.deepEqual(settings.checklist, ['Steps', 'Rail']);
  assert.deepEqual(settings.rotation_member_ids, ['c', 'a']);
  assert.equal(settings.approvals_required, 2);
  assert.deepEqual(configurationFromDraft(initialChoreDraft(settings), members), settings);
});

test('chore form validates the allowable calendar delay, approval count, reminder time and custom order', () => {
  const draft = { ...initialChoreDraft(), title: 'Porch', delay_days: '36500' };
  assert.equal(configurationFromDraft(draft, members).delay_days, 36500);
  assert.equal(configurationFromDraft({ ...draft, delay_days: '0' }, members).delay_days, 0);
  for (const delay_days of ['36501', '-1', '1.1', '']) {
    assert.throws(() => configurationFromDraft({ ...draft, delay_days }, members), /delay/i);
  }
  for (const approvals_required of ['3', '0', '1.5']) {
    assert.throws(() => configurationFromDraft({ ...draft, completion_mode: 'photo_with_approval', approvals_required }, members), /approval/i);
  }
  for (const rotation_member_ids of [[], ['a', 'a'], ['unknown']]) {
    assert.throws(() => configurationFromDraft({ ...draft, rotation_member_ids }, members), /rotation/i);
  }
  assert.throws(() => configurationFromDraft({ ...draft, default_reminder_time: '24:00' }, members), /reminder/i);
});

test('editing a chore preserves its saved default reminder time', () => {
  const settings = configurationFromDraft({ ...initialChoreDraft(), title: 'Porch' }, members);
  for (const default_reminder_time of ['09:00', '08:30:00', '08:30:15.123456']) {
    const draft = { ...initialChoreDraft({ ...settings, default_reminder_time }), title: 'Front porch' };
    assert.equal(configurationFromDraft(draft, members).default_reminder_time, default_reminder_time);
  }
});
