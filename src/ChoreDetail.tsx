import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';
import { finishChore, loadAssignment, loadPhoto, submitPhoto, voteOnProof } from './backend';
import {
  choreDate, currentPhoto, householdDay, householdTime, messageOf, photoExpiryWindow, reviewProofId, statusOf,
  type Assignment, type ProofPhoto, type Vote,
} from './models';
import { discardProof, pickProof, type Proof } from './proof';
import { Button, Card, Icon, Notice, ScreenHeader, colors, styles } from './ui';

type Draft = Proof & { replacesProofId: string | null };
type Operation = 'camera' | 'library' | 'upload' | 'view' | 'approve' | 'reject' | 'done';

export function ChoreDetail({
  assignmentId, today, timeZone, memberId, refreshVersion, onClose, refresh,
}: {
  assignmentId: string; today: string; timeZone: string; memberId: string; refreshVersion: number;
  onClose: () => void; refresh: () => void;
}) {
  const [result, setResult] = useState<{
    version: number; assignment?: Assignment; expiry?: ReturnType<typeof photoExpiryWindow>; error?: string;
  }>();
  const snapshot = result?.version === refreshVersion ? result : undefined;
  const assignment = snapshot?.assignment;
  const expiry = snapshot?.expiry;
  const proofId = assignment?.proof?.id ?? null;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [photo, setPhoto] = useState<ProofPhoto | null>(null);
  const [expiredProofId, setExpiredProofId] = useState<string | null>(null);
  const refreshedExpiry = useRef<string | null>(null);
  const [busy, setBusy] = useState<Operation | null>(null);
  const [error, setError] = useState('');
  const draftRef = useRef<Draft | null>(null);
  const operation = useRef<Operation | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (draftRef.current) discardProof(draftRef.current.uri);
    };
  }, []);

  useEffect(() => {
    let current = true;
    const requestedAt = performance.now();
    loadAssignment(assignmentId).then((latest) => {
      if (!current) return;
      const expiry = photoExpiryWindow(latest, requestedAt, performance.now());
      const pending = draftRef.current;
      if (pending && (!latest.actions.can_submit_photo || pending.replacesProofId !== (latest.proof?.id ?? null))) {
        if (pending.uploadId === latest.proof?.id) setError('');
        replaceDraft(null);
      }
      setPhoto((visible) => currentPhoto(latest, visible) ? visible : null);
      setResult({ version: refreshVersion, assignment: latest, expiry });
    }).catch((failure) => {
      if (current) setResult({ version: refreshVersion, error: messageOf(failure) });
    });
    return () => { current = false; };
  }, [assignmentId, refreshVersion]);

  useEffect(() => {
    if (!proofId || !expiry || refreshedExpiry.current === proofId) return;
    const hideTimer = setTimeout(() => {
      setExpiredProofId(proofId);
      setPhoto((visible) => visible?.proofId === proofId ? null : visible);
    }, Math.max(0, expiry.hideAt - performance.now()));
    const refreshTimer = setTimeout(() => {
      refreshedExpiry.current = proofId;
      refresh();
    }, Math.max(0, expiry.refreshAt - performance.now()));
    return () => { clearTimeout(hideTimer); clearTimeout(refreshTimer); };
  }, [proofId, expiry, refresh]);

  function replaceDraft(next: Draft | null) {
    if (draftRef.current) discardProof(draftRef.current.uri);
    draftRef.current = next;
    setDraft(next);
  }

  async function run(next: Operation, action: () => Promise<void>, willRefresh = false) {
    if (operation.current) return;
    operation.current = next;
    setBusy(next);
    setError('');
    try {
      await action();
    } catch (failure) {
      if (mounted.current) setError(messageOf(failure));
    } finally {
      operation.current = null;
      if (willRefresh) refresh();
      if (mounted.current) setBusy(null);
    }
  }

  if (!assignment) {
    const failure = snapshot?.error;
    return (
      <>
        <ScreenHeader title="Chore details" onBack={onClose} />
        {failure ? (
          <>
            <Notice error message={failure} />
            <Button title="Try again" onPress={refresh} />
          </>
        ) : <ActivityIndicator color={colors.accent} accessibilityLabel="Loading chore" />}
      </>
    );
  }

  const needsApproval = assignment.completion_mode === 'photo_with_approval';
  const mine = assignment.assignee_id === memberId;
  const status = statusOf(assignment, today);
  const scheduled = assignment.status === 'scheduled';
  const awaitingReview = assignment.status === 'awaiting_approval';
  const needsPhoto = assignment.status === 'needs_photo';
  const voteProofId = reviewProofId(assignment);
  const expiresAt = assignment.photo_expires_at;
  const showStoredPhoto = !!proofId && !!expiresAt && !!expiry && expiredProofId !== proofId && performance.now() < expiry.hideAt;
  const displayedPhoto = showStoredPhoto ? currentPhoto(assignment, photo) : null;
  const selected = draft?.replacesProofId === proofId ? draft : null;

  function choose(fromCamera: boolean) {
    return run(fromCamera ? 'camera' : 'library', async () => {
      const next = await pickProof(fromCamera);
      if (!next) return;
      if (mounted.current) replaceDraft({ ...next, replacesProofId: proofId });
      else discardProof(next.uri);
    });
  }

  function upload() {
    if (!selected) return;
    return run('upload', async () => {
      await submitPhoto(assignmentId, selected);
      if (mounted.current) replaceDraft(null);
    }, true);
  }

  function showPhoto() {
    if (!proofId || !expiry) return;
    return run('view', async () => {
      const picture = await loadPhoto(proofId);
      if (!mounted.current) return;
      if (picture && performance.now() < expiry.hideAt) setPhoto({ proofId, uri: picture });
      if (!picture) refresh();
    });
  }

  function vote(decision: Vote) {
    if (!voteProofId) return;
    return run(decision, () => voteOnProof(voteProofId, decision), true);
  }

  const openingTime = householdTime(assignment.opens_at, timeZone);
  const openingDate = choreDate(assignment, today, timeZone, { month: 'short', day: 'numeric' })
    .replace(/^(Today|Tomorrow|Yesterday)$/, value => value.toLowerCase());
  const reminderIsOpeningDay = scheduled && householdDay(assignment.opens_at, timeZone)
    === householdDay(assignment.first_reminder_at, timeZone);

  return (
    <>
      <ScreenHeader title="Chores" onBack={onClose} />
      <Text accessibilityRole="header" style={styles.display}>{assignment.title}</Text>
      <Card>
        <Text style={styles.cardTitle}>{mine ? 'Assigned to you' : 'Assigned to ' + assignment.assignee_name}</Text>
        {scheduled ? (
          <Text style={styles.paragraph}>{mine ? 'You can start' : 'Starts'} {openingDate}{openingTime === '12:00 AM' ? '' : ` at ${openingTime}`}</Text>
        ) : !assignment.completed_at && status !== 'Open' ? <Text style={styles.small}>{status}</Text> : null}
        {awaitingReview && <Text style={styles.paragraph}>{assignment.approvals_required} {assignment.approvals_required === 1 ? 'approval completes' : 'approvals complete'} this turn. Reminders pause during review.</Text>}
        {needsPhoto && (
          <Text style={styles.paragraph}>
            {assignment.proof?.state === 'expired' ? 'The previous photo expired during review.' : 'The previous photo did not receive enough approvals.'}{' '}
            {mine ? 'Submit a new photo for review.' : 'A replacement photo is needed.'}
          </Text>
        )}
        {!assignment.completed_at && !awaitingReview && (
          <Text style={styles.small}>Remind at {householdTime(assignment.first_reminder_at, timeZone, !reminderIsOpeningDay)}</Text>
        )}
        {assignment.completed_at && <Text style={styles.small}>Completed {householdTime(assignment.completed_at, timeZone, true)}</Text>}
      </Card>
      {(assignment.instructions || assignment.checklist.length > 0) ? (
        <Card>
          {assignment.instructions ? <>
            <Text accessibilityRole="header" style={styles.cardTitle}>Instructions</Text>
            <Text style={styles.paragraph}>{assignment.instructions}</Text>
          </> : null}
          {assignment.checklist.length > 0 && <>
            <Text accessibilityRole="header" style={styles.cardTitle}>Checklist</Text>
            {assignment.checklist.map((item, index) => <Text key={index} style={styles.paragraph}>• {item}</Text>)}
          </>}
        </Card>
      ) : null}
      {assignment.actions.can_mark_done && <Button title="Mark done" icon="check" busy={busy === 'done'}
        disabled={busy !== null} onPress={() => run('done', () => finishChore(assignmentId), true)} />}
      {assignment.actions.can_submit_photo && (
        <Card>
          <Text style={styles.sectionTitle}>{needsPhoto ? 'Replacement photo' : assignment.actions.can_mark_done ? 'Optional photo' : 'Proof photo'}</Text>
          {selected && <Image source={{ uri: selected.uri }} style={local.photo} resizeMode="contain" accessibilityLabel="Selected proof photo" />}
          <Button title={selected ? 'Retake photo' : 'Take photo'} icon="camera" secondary
            onPress={() => choose(true)} busy={busy === 'camera'} disabled={busy !== null} />
          <Button title="Choose from library" icon="image" secondary onPress={() => choose(false)}
            busy={busy === 'library'} disabled={busy !== null} />
          {selected && <Button title={needsApproval ? 'Submit for review' : 'Submit photo and finish'} icon="upload" onPress={upload}
            busy={busy === 'upload'} disabled={busy !== null} />}
        </Card>
      )}
      {assignment.had_photo && (
        <Card>
          <Text style={styles.sectionTitle}>{awaitingReview ? 'Photo for review' : 'Submitted photo'}</Text>
          {showStoredPhoto ? (
            <>
              {displayedPhoto ? <Image source={{ uri: displayedPhoto }} style={local.photo} resizeMode="contain" accessibilityLabel="Uploaded proof photo" />
                : <Button title="View photo" icon="image" secondary onPress={showPhoto} busy={busy === 'view'} disabled={busy !== null} />}
              <Text style={styles.small}>Available until {householdTime(expiresAt, timeZone, true)}</Text>
            </>
          ) : <Text style={styles.paragraph}>The photo has expired.</Text>}
          {needsApproval && assignment.proof && (
            <Text style={styles.small}>
              {assignment.proof.approvals} approved · {assignment.proof.rejections} rejected
              {assignment.proof.viewer_vote ? (assignment.proof.viewer_vote === 'approve' ? ' · You approved' : ' · You rejected') : ''}
            </Text>
          )}
          {voteProofId && showStoredPhoto && (
            <>
              <Button title="Approve" icon="check" onPress={() => vote('approve')} busy={busy === 'approve'} disabled={busy !== null} />
              <Button title="Reject" icon="x" secondary onPress={() => vote('reject')} busy={busy === 'reject'} disabled={busy !== null} />
            </>
          )}
        </Card>
      )}
      {error ? <Notice error message={error} /> : null}
    </>
  );
}

const local = StyleSheet.create({
  photo: { height: 240, width: '100%', backgroundColor: colors.page, borderRadius: 13 },
});
