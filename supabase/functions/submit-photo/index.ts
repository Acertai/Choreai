import jpeg from 'npm:jpeg-js@0.4.4';
import { corsHeaders } from 'https://esm.sh/@supabase/supabase-js@2.120.0/cors';
import { adminClient, signedInUser } from '../_shared/supabase.ts';

const maxPhotoBytes = 600 * 1024;
const maxRequestBytes = (maxPhotoBytes * 4) / 3 + 4096;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

async function readSmallJson(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let total = 0;
  let text = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxRequestBytes) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return JSON.parse(text + decoder.decode()) as { assignmentId?: unknown; uploadId?: unknown; photo?: unknown } | null;
}

function isJpeg(base64: string) {
  if (base64.length > (maxPhotoBytes * 4) / 3 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return false;
  const binary = atob(base64);
  if (binary.length < 4 || binary.length > maxPhotoBytes) return false;
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  const image = jpeg.decode(bytes, {
    useTArray: true,
    formatAsRGBA: false,
    tolerantDecoding: false,
    maxResolutionInMP: 3,
    maxMemoryUsageInMB: 32,
  });
  return image.width > 0 && image.height > 0;
}

function photoResponse(body: unknown, init: ResponseInit = {}) {
  return Response.json(body, { ...init, headers: corsHeaders });
}

export async function handleSubmitPhoto(request: Request) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (request.method !== 'POST') return photoResponse({ error: 'Use POST.' }, { status: 405 });
  const user = await signedInUser(request);
  if (!user) return photoResponse({ error: 'Sign in to submit a photo.' }, { status: 401 });

  let submission;
  try {
    submission = await readSmallJson(request);
    if (typeof submission?.assignmentId !== 'string' || !uuid.test(submission.assignmentId) ||
        typeof submission.uploadId !== 'string' || !uuid.test(submission.uploadId)) {
      return photoResponse({ error: 'Provide a valid assignment ID and upload ID.' }, { status: 400 });
    }
    if (typeof submission.photo !== 'string' || !isJpeg(submission.photo)) {
      return photoResponse({ error: 'Choose a valid JPEG photo under 600 KB.' }, { status: 400 });
    }
  } catch {
    return photoResponse({ error: 'This image could not be read. Choose another photo.' }, { status: 400 });
  }

  const { data, error } = await adminClient().rpc('chore_submit_photo', {
    p_assignment_id: submission.assignmentId,
    p_member_id: user.id,
    p_upload_id: submission.uploadId,
    p_jpeg_base64: submission.photo,
  });
  if (error) {
    if (error.code === '42501') return photoResponse({ error: error.message }, { status: 403 });
    if (error.code === 'PT409') return photoResponse({ error: error.message }, { status: 409 });
    if (error.code === '22023') return photoResponse({ error: error.message }, { status: 400 });
    console.error('Photo submission failed', error.code);
    return photoResponse({ error: 'Your photo could not be saved. Please try again.' }, { status: 500 });
  }
  return photoResponse(data);
}

Deno.serve(handleSubmitPhoto);
