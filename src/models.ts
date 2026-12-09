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

export type HistoryCursor = { completed_at: string; id: string };

export type Overview = Lineup & {
  today: string;
  time_zone: string;
  member: Member;
  assignments: Assignment[];
  today_completions: Assignment[];
  today_completed_count: number;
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
  const todo: Assignment[] = [];
  const upcoming: Assignment[] = [];
  const pendingReviews: Assignment[] = [];
  for (const assignment of overview.assignments) {
    if (assignment.completed_at || assignment.status === 'complete') continue;
    if (reviewProofId(assignment)) pendingReviews.push(assignment);
    else if (assignment.status === 'scheduled') upcoming.push(assignment);
    else todo.push(assignment);
  }
  return { todo, upcoming, pendingReviews };
}

export function groupHistory(items: Assignment[], today: string, timeZone: string) {
  const dateOptions = { year: 'numeric', month: 'numeric', day: 'numeric' } as const;
  const formatDate = new Intl.DateTimeFormat('en-US', { ...dateOptions, timeZone });
  const todayLabel = calendarDate(today, dateOptions);
  const todayItems: Assignment[] = [];
  const earlierItems: Assignment[] = [];
  for (const assignment of items) {
    if (!assignment.completed_at) continue;
    const completedDate = formatDate.format(new Date(assignment.completed_at));
    (completedDate === todayLabel ? todayItems : earlierItems).push(assignment);
  }
  return [
    { title: 'Today', items: todayItems },
    { title: 'Earlier', items: earlierItems },
  ].filter((group) => group.items.length > 0);
}

export function mergeHistory(current: Assignment[], page: Assignment[]) {
  const seen = new Set(current.map((assignment) => assignment.id));
  return [...current, ...page.filter((assignment) => !seen.has(assignment.id))];
}

export function calendarDate(day: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(new Date(day + 'T12:00:00Z'));
}

export function householdDay(time: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone,
  }).formatToParts(new Date(time));
  const date = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${date.year}-${date.month}-${date.day}`;
}

export function calendarWeek(today: string) {
  const date = new Date(today);
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - daysSinceMonday);
  return Array.from({ length: 7 }, () => {
    const day = date.toISOString().slice(0, 10);
    date.setUTCDate(date.getUTCDate() + 1);
    return day;
  });
}

function assignmentDay(assignment: Assignment, timeZone: string) {
  return assignment.status === 'scheduled' ? householdDay(assignment.opens_at, timeZone) : assignment.day;
}

export function groupAssignmentsByDay(assignments: Assignment[], timeZone: string) {
  const groups = new Map<string, Assignment[]>();
  for (const assignment of assignments) {
    const day = assignmentDay(assignment, timeZone);
    const group = groups.get(day);
    if (group) group.push(assignment);
    else groups.set(day, [assignment]);
  }
  return groups;
}

export function relativeDayLabel(day: string, today: string, options: Intl.DateTimeFormatOptions) {
  const daysFromToday = (Date.parse(day) - Date.parse(today)) / 86_400_000;
  if (daysFromToday === 0) return 'Today';
  if (daysFromToday === 1) return 'Tomorrow';
  if (daysFromToday === -1) return 'Yesterday';
  return calendarDate(day, options);
}

export function choreDate(assignment: Assignment, today: string, timeZone: string, options: Intl.DateTimeFormatOptions) {
  return relativeDayLabel(assignmentDay(assignment, timeZone), today, options);
}

export function householdTime(time: string, zone: string, withDay = false) {
  return new Intl.DateTimeFormat('en-US', {
    ...(withDay ? { weekday: 'short', month: 'short', day: 'numeric' } : {}),
    hour: 'numeric',
    minute: '2-digit',
    timeZone: zone,
  }).format(new Date(time));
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
