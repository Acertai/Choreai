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
