import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const root = new URL('../public/', import.meta.url);
const id = '12345678-1234-1234-1234-123456789abc';

function worker() {
  const callbacks = new Map();
  const calls = [];
  const listeners = {
    location: { origin: 'https://chores.example' },
    addEventListener: (name, callback) => callbacks.set(name, callback),
    registration: { showNotification: async (...args) => calls.push(args) },
    clients: { matchAll: async () => [], openWindow: async (url) => calls.push(url) },
  };
  runInNewContext(readFileSync(new URL('sw.js', root), 'utf8'), { self: listeners, URL });
  return { callbacks, calls, listeners };
}

test('the home screen manifest uses standalone display and provides both install icons', () => {
  const manifest = JSON.parse(readFileSync(new URL('manifest.webmanifest', root), 'utf8'));
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  for (const size of [192, 512]) {
    const icon = manifest.icons.find(({ sizes }) => sizes === `${size}x${size}`);
    const png = readFileSync(new URL(icon.src.slice(1), root));
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
});

test('a server push displays a notification and tapping it opens the matching chore', async () => {
  const { callbacks, calls } = worker();
  let completion;
  callbacks.get('push')({
    data: { json: () => ({ title: 'Kitchen photo ready for review', body: 'A roommate is waiting.', assignmentId: id }) },
    waitUntil: (promise) => { completion = promise; },
  });
  await completion;
  assert.equal(calls[0][0], 'Kitchen photo ready for review');
  assert.equal(calls[0][1].data.assignmentId, id);

  callbacks.get('notificationclick')({
    notification: { close() {}, data: calls[0][1].data },
    waitUntil: (promise) => { completion = promise; },
  });
  await completion;
  assert.equal(calls[1], '/?assignment=' + id);
});

test('tapping a notification focuses a running app and passes only a validated assignment ID', async () => {
  const { callbacks, calls, listeners } = worker();
  listeners.clients.matchAll = async () => [{
    url: 'https://chores.example/',
    focus: async () => calls.push('focused'),
    postMessage: (message) => calls.push(message.assignmentId),
  }];
  let completion;
  callbacks.get('notificationclick')({
    notification: { close() {}, data: { assignmentId: id } },
    waitUntil: (promise) => { completion = promise; },
  });
  await completion;
  assert.deepEqual(calls, ['focused', id]);

  listeners.clients.matchAll = async () => [];
  callbacks.get('notificationclick')({
    notification: { close() {}, data: { assignmentId: 'https://example.com' } },
    waitUntil: (promise) => { completion = promise; },
  });
  await completion;
  assert.equal(calls.at(-1), '/');
});
