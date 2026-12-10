import type { ChoreConfiguration, Member } from './models';

export function initialChoreDraft(chore?: ChoreConfiguration) {
  return {
    title: chore?.title ?? '',
    instructions: chore?.instructions ?? '',
    checklist: chore?.checklist.join('\n') ?? '',
    completion_mode: (chore?.completion_mode === 'photo' || chore?.completion_mode === 'photo_with_approval'
      ? 'photo_with_approval' : 'done_or_photo') as ChoreConfiguration['completion_mode'],
    approvals_required: String(chore?.approvals_required ?? 1),
    timing_anchor: chore?.timing_anchor ?? 'completion_date',
    delay_days: String(chore?.delay_days ?? 1),
    opening_mode: chore?.opening_mode ?? 'on_reminder_day',
    default_reminder_time: chore?.default_reminder_time ?? '07:00',
    rotation_member_ids: chore?.rotation_member_ids ?? null,
  };
}

export function configurationFromDraft(draft: ReturnType<typeof initialChoreDraft>, members: Member[]): ChoreConfiguration {
  const title = draft.title.trim();
  if (!title) throw new Error('Enter a chore title.');
  if (!/^\d+$/.test(draft.delay_days) || Number(draft.delay_days) > 36500) {
    throw new Error('Choose a delay from 0 to 36500 calendar days.');
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/.test(draft.default_reminder_time)) {
    throw new Error('Choose a valid default reminder time.');
  }
  let approvals: number | null = null;
  if (draft.completion_mode !== 'done') {
    approvals = Number(draft.approvals_required);
    if (!/^[1-9]\d*$/.test(draft.approvals_required) || approvals >= members.length) {
      throw new Error(members.length > 1 ? `Choose between 1 and ${members.length - 1} approvals.` : 'A photo approval needs another roommate.');
    }
  }
  const rotation = draft.rotation_member_ids;
  if (rotation && (!rotation.length || new Set(rotation).size !== rotation.length || rotation.some(id => !members.some(m => m.id === id)))) {
    throw new Error('Choose household members for the custom rotation.');
  }
  return {
    ...draft, title, checklist: draft.checklist.split('\n').map(line => line.trim()).filter(Boolean),
    delay_days: Number(draft.delay_days), approvals_required: approvals,
  };
}
