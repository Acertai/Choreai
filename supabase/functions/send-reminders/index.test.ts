import { Buffer } from 'node:buffer';
import { createECDH, randomBytes } from 'node:crypto';
import ece from 'npm:http_ece@1.2.0';
// @ts-types="npm:@types/web-push@3.6.4"
import webPush from 'npm:web-push@3.6.7';

const serve = Object.getOwnPropertyDescriptor(Deno, 'serve');
Object.defineProperty(Deno, 'serve', { value: () => {}, configurable: true });
const { runWorker } = await import('./index.ts').finally(() => {
  if (serve) Object.defineProperty(Deno, 'serve', serve);
  else Reflect.deleteProperty(Deno, 'serve');
});

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal(actual: unknown, expected: unknown) {
  assert(JSON.stringify(actual) === JSON.stringify(expected),
    `Expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
}

type Rpc = (name: string, parameters?: Record<string, unknown>) =>
  Promise<{ data: unknown; error: { message: string } | null }>;

Deno.test('encrypted browser pushes complete without receipts and expired subscriptions are retired', async () => {
  const keys = webPush.generateVAPIDKeys();
  const environment = {
    WEB_PUSH_PUBLIC_KEY: keys.publicKey,
    WEB_PUSH_PRIVATE_KEY: keys.privateKey,
    WEB_PUSH_SUBJECT: 'mailto:chores@example.invalid',
  };
  const previous = Object.keys(environment).map((name) => [name, Deno.env.get(name)] as const);
  for (const [name, value] of Object.entries(environment)) Deno.env.set(name, value);
  try {
    const receiver = createECDH('prime256v1');
    const p256dh = receiver.generateKeys().toString('base64url');
    const auth = randomBytes(16).toString('base64url');
    const recorded = new Map<string, unknown>();
    const titles: string[] = [];
    const rpc: Rpc = async (name, params) => {
      if (name === 'chore_claim_deliveries') return {
        data: ['active', 'expired'].map((id) => ({ id, claim_token: id + '-claim' })), error: null,
      };
      if (name === 'chore_prepare_delivery') return {
        data: [{
          assignment_id: 'turn', kind: 'review', token: 'web:fixture', chore_title: 'Wipe the mirrors',
          web_push: {
            endpoint: 'https://web.push.apple.com/' + params?.p_delivery_id,
            keys: { p256dh, auth },
          },
        }], error: null,
      };
      if (name === 'chore_record_delivery') {
        equal(params?.p_ticket_id, null);
        recorded.set(String(params?.p_delivery_id), [params?.p_outcome, params?.p_error_code]);
        return { data: true, error: null };
      }
      if (name === 'chore_due_receipts') return { data: [], error: null };
      throw new Error(`Unexpected RPC ${name}`);
    };
    const fetcher: typeof fetch = async (url, options) => {
      equal(new URL(String(url)).hostname, 'web.push.apple.com');
      equal(options?.method, 'POST');
      equal(options?.redirect, 'error');
      const headers = new Headers(options?.headers);
      equal(headers.get('content-encoding'), 'aes128gcm');
      assert(headers.get('authorization')?.startsWith('vapid '), 'Expected VAPID authorization');
      assert(options?.body instanceof Uint8Array, 'Expected binary encrypted content');
      assert(!new TextDecoder().decode(options.body).includes('assignmentId'), 'Expected an encrypted payload');
      const decrypted = ece.decrypt(Buffer.from(options.body), { privateKey: receiver, authSecret: auth });
      titles.push(JSON.parse(decrypted.toString('utf8')).title);
      return new Response(null, { status: String(url).endsWith('/expired') ? 410 : 201 });
    };
    const response = await runWorker(rpc, fetcher);
    equal(response.status, 200);
    equal(titles, ['Wipe the mirrors photo ready for review', 'Wipe the mirrors photo ready for review']);
    equal(recorded.get('active'), ['delivered', null]);
    equal(recorded.get('expired'), ['failed', 'DeviceNotRegistered']);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
});

Deno.test('notifications identify the configured chore and link to assignment details', async () => {
  const recorded: unknown[] = [];
  const sent: unknown[] = [];
  const rpc: Rpc = async (name, params) => {
    if (name === 'chore_claim_deliveries') {
      return { data: [
        { id: 'reminder-claim', claim_token: 'reminder-secret' },
        { id: 'review-claim', claim_token: 'review-secret' },
        { id: 'stale-claim', claim_token: 'stale-secret' },
      ], error: null };
    }
    if (name === 'chore_prepare_delivery') {
      const kind = String(params?.p_delivery_id).split('-')[0];
      equal(params, { p_delivery_id: `${kind}-claim`, p_claim_token: `${kind}-secret` });
      return { data: kind === 'stale' ? [] : [
        {
          assignment_id: `${kind}-assignment`, kind, token: `ExpoPushToken[${kind}]`,
          chore_title: kind === 'reminder' ? 'Water the plants' : 'Clean the bathroom',
        },
      ], error: null };
    }
    if (name === 'chore_record_delivery') {
      recorded.push(params);
      return { data: true, error: null };
    }
    if (name === 'chore_due_receipts') return { data: [], error: null };
    throw new Error(`Unexpected RPC ${name}`);
  };
  const fetcher: typeof fetch = async (url, options) => {
    assert(String(url).endsWith('/send'), 'Expected one Expo send');
    const message = JSON.parse(String(options?.body));
    sent.push({ to: message.to, channelId: message.channelId, title: message.title, data: message.data });
    return Response.json({ data: { status: 'ok', id: `${message.data.kind}-ticket` } });
  };
  const response = await runWorker(rpc, fetcher);
  equal(response.status, 200);
  const summary = await response.json();
  equal(sent, [
    {
      to: 'ExpoPushToken[reminder]', channelId: 'chore-reminders', title: 'Water the plants',
      data: { kind: 'reminder', assignmentId: 'reminder-assignment' },
    },
    {
      to: 'ExpoPushToken[review]', channelId: 'chore-reminders', title: 'Clean the bathroom photo ready for review',
      data: { kind: 'review', assignmentId: 'review-assignment' },
    },
  ]);
  equal(recorded, ['reminder', 'review'].map((kind) => ({
    p_delivery_id: `${kind}-claim`,
    p_claim_token: `${kind}-secret`,
    p_outcome: 'accepted',
    p_ticket_id: `${kind}-ticket`,
    p_error_code: null,
  })));
  equal(summary, {
    attempted: 3, accepted: 2, skipped: 1, providerFailures: 0,
    ambiguous: 0, workerErrors: 0, receiptsChecked: true,
  });
});

Deno.test('an Expo outage reports every provider failure and never retries an ambiguous POST', async () => {
  const recorded: unknown[] = [];
  let sends = 0;
  const rpc: Rpc = async (name, params) => {
    if (name === 'chore_claim_deliveries') return { data: [{ id: 'claim', claim_token: 'secret' }], error: null };
    if (name === 'chore_prepare_delivery') return { data: [
      { assignment_id: 'turn', kind: 'review', token: 'ExpoPushToken[review]' },
    ], error: null };
    if (name === 'chore_record_delivery') {
      recorded.push(params);
      return { data: true, error: null };
    }
    if (name === 'chore_due_receipts') return { data: [], error: null };
    throw new Error(`Unexpected RPC ${name}`);
  };
  const fetcher: typeof fetch = async () => {
    sends += 1;
    return new Response(null, { status: 503 });
  };
  const response = await runWorker(rpc, fetcher);
  equal(response.status, 502);
  const summary = await response.json();
  equal(sends, 1);
  equal(recorded, [{
    p_delivery_id: 'claim',
    p_claim_token: 'secret',
    p_outcome: 'ambiguous',
    p_ticket_id: null,
    p_error_code: 'ExpoRequestFailed',
  }]);
  equal(summary, {
    attempted: 1, accepted: 0, skipped: 0, providerFailures: 1,
    ambiguous: 1, workerErrors: 0, receiptsChecked: true,
  });
});

Deno.test('Expo ticket rejections are definitive and receipts close only their matching tickets', async () => {
  const recorded: Record<string, unknown>[] = [];
  const rpc: Rpc = async (name, params) => {
    if (name === 'chore_claim_deliveries') return { data: [{ id: 'new', claim_token: 'new-secret' }], error: null };
    if (name === 'chore_prepare_delivery') return { data: [
      { assignment_id: 'turn', kind: 'reminder', token: 'ExpoPushToken[retired]' },
    ], error: null };
    if (name === 'chore_record_delivery' && params) {
      recorded.push(params);
      return { data: true, error: null };
    }
    if (name === 'chore_due_receipts') return { data: [
      { id: 'bad', claim_token: 'bad-secret', ticket_id: 'old-bad-ticket', stale: false },
      { id: 'good', claim_token: 'good-secret', ticket_id: 'old-good-ticket', stale: false },
      { id: 'missing', claim_token: 'missing-secret', ticket_id: 'old-missing-ticket', stale: false },
    ], error: null };
    throw new Error(`Unexpected RPC ${name}`);
  };
  const rejected = { status: 'error', details: { error: 'DeviceNotRegistered' } };
  const fetcher: typeof fetch = async (url, options) => {
    if (String(url).endsWith('/send')) return Response.json({ data: rejected });
    assert(String(url).endsWith('/getReceipts'), 'Expected an Expo receipt request');
    equal(JSON.parse(String(options?.body)), { ids: ['old-bad-ticket', 'old-good-ticket', 'old-missing-ticket'] });
    return Response.json({ data: { 'old-bad-ticket': rejected, 'old-good-ticket': { status: 'ok' } } });
  };
  const response = await runWorker(rpc, fetcher);
  equal(response.status, 502);
  const summary = await response.json();
  equal(recorded.sort((a, b) => String(a.p_delivery_id).localeCompare(String(b.p_delivery_id))), [
    { p_delivery_id: 'bad', p_claim_token: 'bad-secret', p_outcome: 'failed',
      p_ticket_id: 'old-bad-ticket', p_error_code: 'DeviceNotRegistered' },
    { p_delivery_id: 'good', p_claim_token: 'good-secret', p_outcome: 'delivered',
      p_ticket_id: 'old-good-ticket', p_error_code: null },
    { p_delivery_id: 'new', p_claim_token: 'new-secret', p_outcome: 'failed',
      p_ticket_id: null, p_error_code: 'DeviceNotRegistered' },
  ]);
  equal(summary, {
    attempted: 1, accepted: 0, skipped: 0, providerFailures: 1,
    ambiguous: 0, workerErrors: 0, receiptsChecked: true,
  });
});

Deno.test('receipt-only Expo outages count as provider failures and return 502', async () => {
  const rpc: Rpc = async (name) => {
    if (name === 'chore_claim_deliveries') return { data: [], error: null };
    if (name === 'chore_due_receipts') return { data: [
      { id: 'receipt-claim', claim_token: 'receipt-secret', ticket_id: 'old-ticket', stale: false },
    ], error: null };
    throw new Error(`Unexpected RPC ${name}`);
  };
  let requests = 0;
  const fetcher: typeof fetch = async (url) => {
    assert(String(url).endsWith('/getReceipts'), 'Expected only the receipt poll');
    requests += 1;
    return new Response(null, { status: 503 });
  };

  const response = await runWorker(rpc, fetcher);
  equal(response.status, 502);
  equal(requests, 1);
  equal(await response.json(), {
    attempted: 0, accepted: 0, skipped: 0, providerFailures: 1,
    ambiguous: 0, workerErrors: 0, receiptsChecked: false,
  });
});

Deno.test('receipt RPC failures count as worker errors without reaching Expo', async () => {
  const rpc: Rpc = async (name) => {
    if (name === 'chore_claim_deliveries') return { data: [], error: null };
    if (name === 'chore_due_receipts') return { data: null, error: { message: 'Database unavailable' } };
    throw new Error(`Unexpected RPC ${name}`);
  };
  let requests = 0;
  const fetcher: typeof fetch = async () => {
    requests += 1;
    return new Response(null, { status: 503 });
  };
  const response = await runWorker(rpc, fetcher);
  equal(response.status, 500);
  equal(requests, 0);
  equal(await response.json(), {
    attempted: 0, accepted: 0, skipped: 0, providerFailures: 0,
    ambiguous: 0, workerErrors: 1, receiptsChecked: false,
  });
});

function singleSend(recordDelivery: Rpc): Rpc {
  return async (name, params) => {
    if (name === 'chore_claim_deliveries') return { data: [{ id: 'claim', claim_token: 'secret' }], error: null };
    if (name === 'chore_prepare_delivery') return { data: [
      { assignment_id: 'turn', kind: 'reminder', token: 'ExpoPushToken[recipient]' },
    ], error: null };
    if (name === 'chore_due_receipts') return { data: [], error: null };
    if (name === 'chore_record_delivery') return recordDelivery(name, params);
    throw new Error(`Unexpected RPC ${name}`);
  };
}

Deno.test('a send outage still counts when recording the ambiguous result also fails', async () => {
  let sends = 0;
  const rpc = singleSend(async () => ({ data: null, error: { message: 'Database unavailable' } }));
  const fetcher: typeof fetch = async () => {
    sends += 1;
    throw new DOMException('The Expo request timed out', 'TimeoutError');
  };

  const response = await runWorker(rpc, fetcher);
  equal(response.status, 502);
  equal(sends, 1);
  equal(await response.json(), {
    attempted: 1, accepted: 0, skipped: 0, providerFailures: 1,
    ambiguous: 1, workerErrors: 1, receiptsChecked: true,
  });
});

const requestFailures = [
  { name: 'structured throttle rejection', response: () =>
    Response.json({ errors: [{ code: 'TOO_MANY_REQUESTS', message: 'Project rate limit reached' }] }, { status: 429 }),
    outcome: 'failed', code: 'TOO_MANY_REQUESTS' },
  { name: 'bare 401 rejection', response: () => new Response(null, { status: 401 }),
    outcome: 'failed', code: 'ExpoHTTP401' },
  { name: 'bare 400 rejection', response: () => new Response(null, { status: 400 }),
    outcome: 'failed', code: 'ExpoHTTP400' },
  { name: 'HTTP timeout', response: () => new Response(null, { status: 408 }),
    outcome: 'ambiguous', code: 'ExpoRequestFailed' },
  { name: 'unreadable successful response', response: () => new Response('<html>Proxy response</html>'),
    outcome: 'ambiguous', code: 'ExpoRequestFailed' },
] as const;

for (const failure of requestFailures) {
  Deno.test(`Expo ${failure.name} is recorded as ${failure.outcome}`, async () => {
    const recorded: unknown[] = [];
    const rpc = singleSend(async (_, params) => {
      recorded.push(params);
      return { data: true, error: null };
    });

    const response = await runWorker(rpc, async () => failure.response());
    equal(response.status, 502);
    equal(recorded, [{
      p_delivery_id: 'claim',
      p_claim_token: 'secret',
      p_outcome: failure.outcome,
      p_ticket_id: null,
      p_error_code: failure.code,
    }]);
  });
}
