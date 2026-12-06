import { adminClient } from '../_shared/supabase.ts';

type Target = { assignment_id: string; token: string };
type PushResult = { status: 'ok' | 'error'; id?: string; details?: { error?: string } };
type DeliveryState = 'accepted' | 'delivered' | 'skipped' | 'failed';
type Client = ReturnType<typeof adminClient>;

async function expoRequest<T>(path: string, body: unknown): Promise<T> {
  const accessToken = Deno.env.get('EXPO_ACCESS_TOKEN');
  const response = await fetch(`https://exp.host/--/api/v2/push/${path}`, {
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

async function record(client: Client, id: string, state: DeliveryState, ticketId?: string, errorCode?: string) {
  const { error } = await client.rpc('chore_update_delivery', {
    p_delivery_id: id, p_outcome: state, p_ticket_id: ticketId ?? null, p_error_code: errorCode ?? null,
  });
  if (error) throw new Error(error.message);
}

async function sendOne(client: Client, id: string) {
  const { data, error } = await client.rpc('chore_reminder_target', { p_delivery_id: id });
  if (error) throw new Error(error.message);
  const target = (data as Target[])[0];
  if (!target) {
    await record(client, id, 'skipped');
    return false;
  }

  let ticket: PushResult;
  try {
    ticket = await expoRequest<PushResult>('send', {
      to: target.token,
      title: 'Chore reminder',
      body: 'A chore is waiting for your photo.',
      sound: 'default',
      channelId: 'chore-reminders',
      ttl: 300,
      data: { assignmentId: target.assignment_id },
    });
  } catch {
    await record(client, id, 'failed', undefined, 'ExpoRequestFailed');
    return false;
  }
  if (ticket.status === 'ok' && ticket.id) {
    await record(client, id, 'accepted', ticket.id);
    return true;
  }
  await record(client, id, 'failed', undefined, ticket.details?.error ?? 'Rejected');
  return false;
}

async function collectReceipts(client: Client) {
  const { data, error } = await client.rpc('chore_due_receipts');
  if (error) throw new Error(error.message);
  const due = data as { id: string; ticket_id: string; stale: boolean }[];
  if (!due.length) return;
  const receipts = await expoRequest<Record<string, PushResult>>('getReceipts', { ids: due.map((row) => row.ticket_id) });
  const updates = await Promise.allSettled(due.map(async (row) => {
    const receipt = receipts[row.ticket_id];
    if (receipt?.status === 'ok') await record(client, row.id, 'delivered');
    else if (receipt?.status === 'error') await record(client, row.id, 'failed', undefined, receipt.details?.error ?? 'Rejected');
    else if (row.stale) await record(client, row.id, 'failed', undefined, 'ReceiptUnavailable');
  }));
  if (updates.some((result) => result.status === 'rejected')) throw new Error('Some push receipts could not be saved');
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const expected = Deno.env.get('CHORE_CRON_SECRET');
  if (!expected || request.headers.get('x-chore-cron-secret') !== expected) {
    return new Response(null, { status: 401 });
  }

  const client = adminClient();
  const { data, error } = await client.rpc('chore_claim_reminders');
  if (error) {
    console.error('Could not claim chore reminders', error.code);
    return new Response(null, { status: 500 });
  }
  const [deliveries, receipts] = await Promise.all([
    Promise.allSettled((data as { id: string }[]).map(({ id }) => sendOne(client, id))),
    collectReceipts(client).catch(() => false),
  ]);
  const accepted = deliveries.filter((result) => result.status === 'fulfilled' && result.value).length;
  const failed = deliveries.filter((result) => result.status === 'rejected').length;
  if (failed || receipts === false) console.error('Reminder worker reported errors', { failed, receipts });
  return Response.json({ attempted: deliveries.length, accepted, workerErrors: failed, receiptsChecked: receipts !== false });
});
