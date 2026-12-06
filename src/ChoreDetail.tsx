import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';
import { loadAssignment, loadPhoto, submitPhoto } from './backend';
import { calendarDate, householdTime, messageOf, reminderIntervalLabel, statusOf, type Assignment, type Overview } from './models';
import { discardProof, pickProof, type Proof } from './proof';
import { Button, Card, Icon, Notice, ScreenHeader, colors, styles } from './ui';

export function ChoreDetail({
  assignmentId, overview, onClose, onSaved,
}: { assignmentId: string; overview: Overview; onClose: () => void; onSaved: () => void }) {
  const [assignment, setAssignment] = useState<Assignment | undefined>(() =>
    [...overview.assignments, ...overview.history].find(({ id }) => id === assignmentId),
  );
  const [proof, setProof] = useState<Proof | null>(null);
  const [photo, setPhoto] = useState('');
  const [busy, setBusy] = useState<'camera' | 'library' | 'upload' | 'view' | null>(null);
  const [error, setError] = useState('');
  const [expired, setExpired] = useState(false);
  const proofRef = useRef<Proof | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    loadAssignment(assignmentId).then((result) => {
      if (mounted.current) setAssignment((previous) => previous?.completed_at ? previous : result);
    }).catch((failure) => {
      if (mounted.current) setError(messageOf(failure));
    });
    return () => {
      mounted.current = false;
      if (proofRef.current) discardProof(proofRef.current.uri);
    };
  }, [assignmentId]);

  useEffect(() => {
    if (!assignment?.photo_expires_at) return;
    const remove = () => {
      setPhoto('');
      setExpired(true);
    };
    const remaining = new Date(assignment.photo_expires_at).getTime() - Date.now();
    if (remaining <= 0) return remove();
    const timer = setTimeout(remove, remaining);
    return () => clearTimeout(timer);
  }, [assignment?.photo_expires_at]);

  function replaceProof(next: Proof | null) {
    if (proofRef.current) discardProof(proofRef.current.uri);
    proofRef.current = next;
    setProof(next);
  }

  async function choose(fromCamera: boolean) {
    setBusy(fromCamera ? 'camera' : 'library');
    setError('');
    try {
      const next = await pickProof(fromCamera);
      if (next && mounted.current) replaceProof(next);
      else if (next) discardProof(next.uri);
    } catch (failure) {
      if (mounted.current) setError(messageOf(failure));
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  async function upload() {
    if (!proof || !assignment) return;
    setBusy('upload');
    setError('');
    try {
      const completed = await submitPhoto(assignment.id, proof.base64);
      if (!mounted.current) return;
      setAssignment(completed);
      replaceProof(null);
      onSaved();
    } catch (failure) {
      if (mounted.current) setError(messageOf(failure));
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  async function showPhoto() {
    setBusy('view');
    setError('');
    try {
      const picture = await loadPhoto(assignmentId);
      if (!mounted.current) return;
      if (picture) setPhoto(picture);
      else setExpired(true);
    } catch (failure) {
      if (mounted.current) setError(messageOf(failure));
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  if (!assignment) {
    return (
      <>
        <ScreenHeader title="Chore details" onBack={onClose} />
        {error ? <Notice error message={error} /> : <ActivityIndicator color={colors.green} accessibilityLabel="Loading chore" />}
      </>
    );
  }

  const mine = assignment.assignee_id === overview.member.id;
  const done = !!assignment.completed_at;
  const status = statusOf(assignment, overview.today);
  return (
    <>
      <ScreenHeader title="Chore details" onBack={onClose} />
      <View style={styles.stack}>
        <Text style={styles.small}>{calendarDate(assignment.day, { weekday: 'long', month: 'long', day: 'numeric' })}</Text>
        <Text accessibilityRole="header" style={styles.display}>{assignment.title}</Text>
      </View>
      <Card>
        <View style={styles.row}>
          <View style={styles.iconWell}><Icon name={done ? 'check' : 'clipboard'} /></View>
          <View style={styles.grow}>
            <Text style={styles.cardTitle}>{done ? 'Completed' : status === 'Overdue' ? 'Overdue' : 'Waiting for photo'}</Text>
            <Text style={styles.paragraph}>{mine ? 'Assigned to you' : 'Assigned to ' + assignment.assignee_name}</Text>
          </View>
        </View>
        {assignment.instructions ? <Text style={styles.paragraph}>{assignment.instructions}</Text> : null}
        {!done && (
          <Text style={styles.small}>
            Reminders every {reminderIntervalLabel(assignment.reminder_interval_minutes)} from {householdTime(assignment.first_reminder_at, overview.time_zone, true)}
          </Text>
        )}
        {assignment.completed_at && <Text style={styles.small}>Completed {householdTime(assignment.completed_at, overview.time_zone, true)}</Text>}
      </Card>
      {!done && mine && (
        <Card>
          <Text style={styles.sectionTitle}>Photo proof</Text>
          {proof && <Image source={{ uri: proof.uri }} style={local.photo} resizeMode="contain" accessibilityLabel="Selected proof photo" />}
          <Button title={proof ? 'Retake photo' : 'Take photo'} icon="camera" secondary={!!proof}
            onPress={() => choose(true)} busy={busy === 'camera'} disabled={busy !== null} />
          <Button title="Choose from library" icon="image" secondary onPress={() => choose(false)}
            busy={busy === 'library'} disabled={busy !== null} />
          {proof && <Button title="Submit proof" icon="check" onPress={upload} busy={busy === 'upload'} disabled={busy !== null} />}
          <Text style={styles.small}>Reminders stop after your photo is saved. Photos are cleared every Monday at midnight.</Text>
        </Card>
      )}
      {done && (
        <Card>
          <Text style={styles.sectionTitle}>Photo proof</Text>
          {assignment.photo_available && !expired ? (
            <>
              {photo ? <Image source={{ uri: photo }} style={local.photo} resizeMode="contain" accessibilityLabel="Uploaded proof photo" />
                : <Button title="View photo" icon="image" secondary onPress={showPhoto} busy={busy === 'view'} />}
              {assignment.photo_expires_at && <Text style={styles.small}>Removed {householdTime(assignment.photo_expires_at, overview.time_zone, true)}</Text>}
            </>
          ) : <Text style={styles.paragraph}>The photo has been cleared. Completion is recorded.</Text>}
        </Card>
      )}
      {error ? <Notice error message={error} /> : null}
    </>
  );
}

const local = StyleSheet.create({
  photo: { height: 240, width: '100%', backgroundColor: colors.canvas, borderRadius: 13 },
});
