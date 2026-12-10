import { adminClient } from '../_shared/supabase.ts';
import { sendWebPush, type Subscription } from './web-push.ts';

type Claim = { id: string; claim_token: string };
type DueReceipt = Claim & { ticket_id: string; stale: boolean };
type Target = {
  assignment_id: string;
  token: string;
  kind: 'reminder' | 'review' | 'approval';
  chore_title?: string;
  web_push?: Subscription;
};
type PushResult = { status: 'ok' | 'error'; id?: string; details?: { error?: string } };
type DeliveryState = 'accepted' | 'delivered' | 'failed' | 'ambiguous';
type Rpc = (name: string, parameters?: Record<string, unknown>) =>
  PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>;

const notificationBody: Record<Target['kind'], string> = {
  reminder: 'Your chore is ready to complete.',
  review: 'A roommate is waiting for your vote.',
  approval: 'A roommate approved your photo.',
};

const rejectionStatuses = new Set([400, 401, 403, 404, 405, 413, 415, 422, 429]);
const expoRejectionCodes = new Set([
  'UNAUTHORIZED',
  'TOO_MANY_REQUESTS',
  'PUSH_TOO_MANY_EXPERIENCE_IDS',
  'PUSH_TOO_MANY_NOTIFICATIONS',
  'PUSH_TOO_MANY_RECEIPTS',
]);

class ExpoRejection extends Error {
  constructor(readonly code: string) {
    super('Expo rejected the request');
  }
}

async function expoRequest<T>(fetcher: typeof fetch, path: string, body: unknown): Promise<T> {
  const accessToken = Deno.env.get('EXPO_ACCESS_TOKEN');
  const response = await fetcher(`https://exp.host/--/api/v2/push/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null) as { errors?: { code?: unknown }[] } | null;
    const requestError = Array.isArray(result?.errors)
      ? result.errors.find((error) => typeof error?.code === 'string')?.code
      : undefined;
    const code = typeof requestError === 'string' ? requestError : undefined;
    const rejected = rejectionStatuses.has(response.status) || (code !== undefined && expoRejectionCodes.has(code));
    // A timeout can follow a send already accepted by Expo.
    if (response.status !== 408 && rejected) {
      throw new ExpoRejection(code || `ExpoHTTP${response.status}`);
    }
    throw new Error(`Expo HTTP ${response.status}`);
  }
  const result = await response.json() as { data?: T } | null;
  if (!result?.data) throw new Error('Expo returned no result');
  return result.data;
}

async function record(rpc: Rpc, claim: Claim, state: DeliveryState, ticketId?: string, errorCode?: string) {
  const { data, error } = await rpc('chore_record_delivery', {
    p_delivery_id: claim.id,
    p_claim_token: claim.claim_token,
    p_outcome: state,
    p_ticket_id: ticketId ?? null,
    p_error_code: errorCode ?? null,
  });
  if (error) throw new Error(error.message);
  return data === true;
}

async function sendOne(rpc: Rpc, fetcher: typeof fetch, claim: Claim) {
  const { data, error } = await rpc('chore_prepare_delivery', {
    p_delivery_id: claim.id,
    p_claim_token: claim.claim_token,
  });
  if (error) throw new Error(error.message);

  const target = (data as Target[])[0];
  if (!target) return { outcome: 'skipped', recorded: true } as const;

  const title = target.kind === 'review'
    ? `${target.chore_title ?? 'Chore'} photo ready for review`
    : target.kind === 'approval'
      ? `${target.chore_title ?? 'Chore'} photo approved`
      : target.chore_title ?? 'Chore reminder';
  const message = { title, body: notificationBody[target.kind], kind: target.kind, assignmentId: target.assignment_id };
  if (target.web_push) {
    const result = await sendWebPush(fetcher, target.web_push, message)
      .catch(() => ({ outcome: 'ambiguous', errorCode: 'WebPushRequestFailed' } as const));
    const recorded = await record(rpc, claim, result.outcome, undefined, 'errorCode' in result ? result.errorCode : undefined)
      .catch(() => false);
    return { outcome: result.outcome === 'delivered' ? 'accepted' : result.outcome, recorded };
  }

  let outcome: 'accepted' | 'failed' | 'ambiguous';
  let ticketId: string | undefined;
  let errorCode: string | undefined;
  try {
    const ticket = await expoRequest<PushResult>(fetcher, 'send', {
      to: target.token,
      title: message.title,
      body: message.body,
      sound: 'default',
      channelId: 'chore-reminders',
      ttl: 300,
      data: { kind: target.kind, assignmentId: target.assignment_id },
    });
    if (ticket.status === 'ok' && typeof ticket.id === 'string' && ticket.id) {
      outcome = 'accepted';
      ticketId = ticket.id;
    } else if (ticket.status === 'error') {
      outcome = 'failed';
      errorCode = ticket.details?.error ?? 'Rejected';
    } else {
      outcome = 'ambiguous';
      errorCode = 'MissingTicket';
    }
  } catch (error) {
    if (error instanceof ExpoRejection) {
      outcome = 'failed';
      errorCode = error.code;
    } else {
      outcome = 'ambiguous';
      errorCode = 'ExpoRequestFailed';
    }
  }

  const recorded = await record(rpc, claim, outcome, ticketId, errorCode).catch(() => false);
  return { outcome, recorded };
}

async function collectReceipts(rpc: Rpc, fetcher: typeof fetch) {
  const { data, error } = await rpc('chore_due_receipts');
  if (error) throw new Error(error.message);
  const due = data as DueReceipt[];
  if (!due.length) return 'checked';

  let receipts: Record<string, PushResult>;
  try {
    receipts = await expoRequest<Record<string, PushResult>>(
      fetcher, 'getReceipts', { ids: due.map((row) => row.ticket_id) },
    );
    if (typeof receipts !== 'object' || Array.isArray(receipts)) return 'providerError';
  } catch {
    return 'providerError';
  }
  const updates = await Promise.allSettled(due.map(async (row) => {
    const receipt = receipts[row.ticket_id];
    if (receipt?.status === 'ok') {
      await record(rpc, row, 'delivered', row.ticket_id);
    } else if (receipt?.status === 'error') {
      await record(rpc, row, 'failed', row.ticket_id, receipt.details?.error ?? 'Rejected');
    } else if (row.stale) {
      await record(rpc, row, 'failed', row.ticket_id, 'ReceiptUnavailable');
    }
  }));
  if (updates.some((result) => result.status === 'rejected')) throw new Error('Some push receipts could not be saved');
  return 'checked';
}

export async function runWorker(rpc: Rpc, fetcher: typeof fetch = fetch) {
  const { data, error } = await rpc('chore_claim_deliveries');
  if (error) {
    console.error('Could not claim chore notifications', error.code);
    return new Response(null, { status: 500 });
  }
  const [deliveries, receipts] = await Promise.all([
    Promise.allSettled((data as Claim[]).map((claim) => sendOne(rpc, fetcher, claim))),
    collectReceipts(rpc, fetcher).catch(() => 'workerError' as const),
  ]);
  const counts = {
    attempted: deliveries.length,
    accepted: 0,
    skipped: 0,
    providerFailures: receipts === 'providerError' ? 1 : 0,
    ambiguous: 0,
    workerErrors: receipts === 'workerError' ? 1 : 0,
    receiptsChecked: receipts === 'checked',
  };
  for (const delivery of deliveries) {
    if (delivery.status === 'rejected') {
      counts.workerErrors += 1;
      continue;
    }

    const { outcome, recorded } = delivery.value;
    if (!recorded) counts.workerErrors += 1;
    if (outcome === 'accepted') counts.accepted += 1;
    else if (outcome === 'skipped') counts.skipped += 1;
    else {
      counts.providerFailures += 1;
      if (outcome === 'ambiguous') counts.ambiguous += 1;
    }
  }
  if (counts.providerFailures || counts.workerErrors || !counts.receiptsChecked) {
    console.error('Chore notification worker reported errors', counts);
  }
  if (counts.accepted === 0 && counts.providerFailures) return Response.json(counts, { status: 502 });
  if (counts.accepted === 0 && counts.workerErrors) return Response.json(counts, { status: 500 });
  return Response.json(counts);
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const expected = Deno.env.get('CHORE_CRON_SECRET');
  if (!expected || request.headers.get('x-chore-cron-secret') !== expected) {
    return new Response(null, { status: 401 });
  }

  const client = adminClient();
  return runWorker((name, parameters) => client.rpc(name, parameters));
});
