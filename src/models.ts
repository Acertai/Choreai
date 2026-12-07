export type Member = { id: string; name: string; is_admin: boolean };
export type RotationMember = { name: string; position: number };

export const defaultReminderIntervalMinutes = 60;
export const reminderIntervals = [5, 15, 30, defaultReminderIntervalMinutes, 120, 240] as const;

export type Assignment = {
  id: string;
  day: string;
  title: string;
  instructions: string;
  assignee_id: string;
  assignee_name: string;
  first_reminder_at: string;
  reminder_interval_minutes?: number;
  completed_at: string | null;
  photo_available: boolean;
  photo_expires_at: string | null;
};

export type ChoreSchedule = {
  id: string;
  title: string;
  instructions: string;
  starts_on: string;
  first_reminder: string;
  reminder_interval_minutes?: number;
  rotation_offset: number;
  rotation_started?: boolean;
};

export type Overview = {
  today: string;
  time_zone: string;
  member: Member;
  members: RotationMember[];
  assignments: Assignment[];
  history: Assignment[];
  chores: ChoreSchedule[];
};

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
    // The overview only returns the latest 50 history records.
    countIsLowerBound: recentCompletions.length === 50,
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

export function reminderIntervalLabel(minutes = defaultReminderIntervalMinutes) {
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

export function statusOf(assignment: Assignment, today: string) {
  if (assignment.completed_at) return 'Done';
  if (assignment.day < today) return 'Overdue';
  return 'Open';
}

export function messageOf(error: unknown) {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message;
  return 'Something went wrong. Please try again.';
}
