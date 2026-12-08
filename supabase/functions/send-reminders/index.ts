import { adminClient } from '../_shared/supabase.ts';

type Claim = { id: string; claim_token: string };
type DueReceipt = Claim & { ticket_id: string; stale: boolean };
type Target = { assignment_id: string; token: string; kind: 'reminder' | 'review' };
type PushResult = { status: 'ok' | 'error'; id?: string; details?: { error?: string } };
type DeliveryState = 'accepted' | 'delivered' | 'failed' | 'ambiguous';
type Rpc = (name: string, parameters?: Record<string, unknown>) =>
  PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>;

const copy: Record<Target['kind'], { title: string; body: string }> = {
  reminder: { title: 'Chore reminder', body: 'Your chore is ready to complete.' },
  review: { title: 'Kitchen photo ready for review', body: 'A roommate is waiting for your vote.' },
};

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
  if (!response.ok) throw new Error(`Expo HTTP ${response.status}`);
  const result = await response.json() as { data?: T };
  if (!result.data) throw new Error('Expo returned no result');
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
  if (!target) return 'skipped';

  let outcome: 'accepted' | 'failed' | 'ambiguous';
  let ticketId: string | undefined;
  let errorCode: string | undefined;
  try {
    const ticket = await expoRequest<PushResult>(fetcher, 'send', {
      to: target.token,
      ...copy[target.kind],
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
  } catch {
    outcome = 'ambiguous';
    errorCode = 'ExpoRequestFailed';
  }

  if (!await record(rpc, claim, outcome, ticketId, errorCode)) {
    throw new Error('Dispatch outcome could not be recorded');
  }
  return outcome;
}

async function collectReceipts(rpc: Rpc, fetcher: typeof fetch) {
  const { data, error } = await rpc('chore_due_receipts');
  if (error) throw new Error(error.message);
  const due = data as DueReceipt[];
  if (!due.length) return;

  const receipts = await expoRequest<Record<string, PushResult>>(
    fetcher, 'getReceipts', { ids: due.map((row) => row.ticket_id) },
  );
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
}

export async function runWorker(rpc: Rpc, fetcher: typeof fetch = fetch) {
  const { data, error } = await rpc('chore_claim_deliveries');
  if (error) {
    console.error('Could not claim chore notifications', error.code);
    return new Response(null, { status: 500 });
  }
  const [deliveries, receiptsChecked] = await Promise.all([
    Promise.allSettled((data as Claim[]).map((claim) => sendOne(rpc, fetcher, claim))),
    collectReceipts(rpc, fetcher).then(() => true, () => false),
  ]);
  const counts = {
    attempted: deliveries.length,
    accepted: 0,
    skipped: 0,
    providerFailures: 0,
    ambiguous: 0,
    workerErrors: 0,
    receiptsChecked,
  };
  for (const delivery of deliveries) {
    if (delivery.status === 'rejected') counts.workerErrors += 1;
    else if (delivery.value === 'accepted') counts.accepted += 1;
    else if (delivery.value === 'skipped') counts.skipped += 1;
    else {
      counts.providerFailures += 1;
      if (delivery.value === 'ambiguous') counts.ambiguous += 1;
    }
  }
  if (counts.providerFailures || counts.workerErrors || !counts.receiptsChecked) {
    console.error('Chore notification worker reported errors', counts);
  }
  const status = counts.providerFailures > 0 && counts.accepted === 0 ? 502 : 200;
  return Response.json(counts, { status });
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
