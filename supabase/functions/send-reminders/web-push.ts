// @ts-types="npm:@types/web-push@3.6.4"
import webPush from 'npm:web-push@3.6.7';

export type Subscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export async function sendWebPush(fetcher: typeof fetch, subscription: Subscription, payload: object) {
  const publicKey = Deno.env.get('WEB_PUSH_PUBLIC_KEY');
  const privateKey = Deno.env.get('WEB_PUSH_PRIVATE_KEY');
  const subject = Deno.env.get('WEB_PUSH_SUBJECT');
  if (!publicKey || !privateKey || !subject) throw new Error('Web Push is not configured.');

  const endpoint = new URL(subscription.endpoint);
  if (endpoint.protocol !== 'https:' || endpoint.port || endpoint.username || endpoint.password ||
      !/^(fcm\.googleapis\.com|[a-z0-9-]+\.push\.apple\.com|updates\.push\.services\.mozilla\.com)$/.test(endpoint.hostname)) {
    throw new Error('Invalid Web Push endpoint.');
  }

  const request = webPush.generateRequestDetails(subscription, JSON.stringify(payload), {
    vapidDetails: { subject, publicKey, privateKey },
    TTL: 300,
    urgency: 'high',
  });
  const response = await fetcher(endpoint, {
    method: 'POST',
    headers: request.headers as Record<string, string>,
    body: new Uint8Array(request.body!),
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });

  if (response.ok) return { outcome: 'delivered' } as const;
  if (response.status === 404 || response.status === 410) {
    return { outcome: 'failed', errorCode: 'DeviceNotRegistered' } as const;
  }
  return {
    outcome: response.status === 408 || response.status >= 500 ? 'ambiguous' : 'failed',
    errorCode: `WebPushHTTP${response.status}`,
  } as const;
}
