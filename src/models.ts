export type Member = { id: string; name: string; position: number; is_admin: boolean };
export type ChoreRules = {
  title: string;
  instructions: string;
  checklist: string[];
  completion_mode: 'done' | 'photo' | 'done_or_photo' | 'photo_with_approval';
  approvals_required: number | null;
  timing_anchor: 'scheduled_date' | 'completion_date';
  delay_days: number;
  opening_mode: 'at_handoff' | 'on_reminder_day' | 'at_reminder_time';
  default_reminder_time: string;
};
export type ChoreConfiguration = ChoreRules & { rotation_member_ids: string[] | null };
export type Chore = ChoreConfiguration & { id: string; revision: number; initialized: boolean };
export type Vote = 'approve' | 'reject';

export const reminderIntervals = [5, 15, 30, 60, 120, 240] as const;

export type ReminderPreference = {
  chore_id: string;
  uses_default_time: boolean;
  preferred_time: string;
  repeat_minutes: number | null;
  muted: boolean;
};

export type Assignment = ChoreRules & {
  id: string;
  chore_id: string;
  day: string;
  assigned_at: string;
  opens_at: string;
  assignee_id: string;
  assignee_name: string;
  status: 'scheduled' | 'open' | 'awaiting_approval' | 'needs_photo' | 'complete';
  first_reminder_at: string;
  completed_at: string | null;
  had_photo: boolean;
  photo_available: boolean;
  photo_expires_at: string | null;
  photo_remaining_ms: number;
  proof: {
    id: string;
    state: 'pending' | 'approved' | 'rejected' | 'expired';
    uploaded_at: string;
    expires_at: string;
    approvals: number;
    rejections: number;
    viewer_vote: Vote | null;
  } | null;
  actions: { can_submit_photo: boolean; can_vote: boolean; can_mark_done: boolean };
};

export type Lineup = {
  members: Member[];
  lineup_revision: number;
};

export type Overview = Lineup & {
  today: string;
  time_zone: string;
  member: Member;
  assignments: Assignment[];
  history: Assignment[];
  chores: Chore[];
  preferences: ReminderPreference[];
};

export type ProofPhoto = { proofId: string; uri: string };

export function reviewProofId(assignment: Assignment) {
  return assignment.actions.can_vote ? assignment.proof?.id ?? null : null;
}

export function currentPhoto(assignment: Assignment, photo: ProofPhoto | null) {
  return assignment.photo_available && photo && photo.proofId === assignment.proof?.id ? photo.uri : null;
}

export function photoExpiryWindow(assignment: Assignment, requestedAt: number, receivedAt: number) {
  if (!assignment.photo_available) return null;
  // The server's sample falls between the request and response timestamps.
  const remaining = assignment.photo_remaining_ms;
  return { hideAt: requestedAt + remaining, refreshAt: receivedAt + remaining + 1 };
}

export function overviewWithReminder(overview: Overview, saved: ReminderPreference): Overview {
  return {
    ...overview,
    preferences: overview.preferences.map((preference) => preference.chore_id === saved.chore_id ? saved : preference),
  };
}

export function todayActivity(overview: Overview) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: overview.time_zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const [year, month, day] = overview.today.split('-');
  const householdDate = `${month}/${day}/${year}`;
  const completedToday = (assignment: Assignment) =>
    assignment.completed_at !== null && formatter.format(new Date(assignment.completed_at)) === householdDate;

  const assignments = new Map(
    overview.assignments
      .filter((assignment) => !assignment.completed_at || completedToday(assignment))
      .map((assignment) => [assignment.id, assignment]),
  );
  const recentCompletions = overview.history.filter(completedToday);
  for (const assignment of recentCompletions) {
    if (!assignments.has(assignment.id)) assignments.set(assignment.id, assignment);
  }
  const visible = [...assignments.values()];
  return {
    assignments: visible,
    completedCount: visible.filter(completedToday).length,
    pendingReviews: overview.assignments.filter((assignment) => reviewProofId(assignment)),
  };
}

export function calendarDate(day: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(new Date(day + 'T12:00:00Z'));
}

export function householdTime(time: string, zone: string, withDay = false) {
  return new Intl.DateTimeFormat('en-US', {
    ...(withDay ? { weekday: 'short', month: 'short', day: 'numeric' } : {}),
    hour: 'numeric',
    minute: '2-digit',
    timeZone: zone,
  }).format(new Date(time));
}

export function reminderIntervalLabel(minutes: number | null) {
  if (minutes === null) return 'No repeats';
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

export function statusOf(assignment: Assignment, today: string) {
  switch (assignment.status) {
    case 'complete': return 'Done';
    case 'awaiting_approval': return 'Awaiting approval';
    case 'needs_photo': return 'New photo needed';
    case 'scheduled': return 'Scheduled';
    case 'open': return assignment.timing_anchor === 'scheduled_date' && assignment.day < today ? 'Overdue' : 'Open';
  }
}

export function messageOf(error: unknown) {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message;
  return 'Something went wrong. Please try again.';
}
