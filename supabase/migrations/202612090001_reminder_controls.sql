-- Bring legacy minute-based repeats into the supported hourly range.
alter table household.preferences drop constraint preferences_repeat_minutes_check;
update household.preferences set repeat_minutes = 60 where repeat_minutes < 60;
alter table household.preferences
  add constraint preferences_repeat_minutes_check check (
    repeat_minutes between 60 and 720 and repeat_minutes % 60 = 0
  );

alter table household.chores alter column default_reminder_time set default '07:00';
