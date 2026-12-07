import assert from 'node:assert/strict';
import test from 'node:test';
import { signOutOfDevice } from '../src/device-sign-out.ts';

test('sign-out continues when notification cleanup fails', async () => {
  let signedOut = false;

  await signOutOfDevice(
    async () => { throw new Error('Connection lost'); },
    async () => { signedOut = true; },
  );

  assert.equal(signedOut, true);
});

test('sign-out aborts stalled notification cleanup before ending the session', async () => {
  let cleanupSignal;

  await signOutOfDevice(
    async (signal) => {
      cleanupSignal = signal;
      await new Promise(() => {});
    },
    async () => { assert.equal(cleanupSignal.aborted, true); },
    5,
  );
});
