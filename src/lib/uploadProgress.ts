/* Fix 167: how much of a photo has really gone up.

   fetch() cannot tell how much of a file has been sent; XMLHttpRequest can.
   The Supabase client still builds every upload itself (address, sign-in,
   file, errors). Only the last step, sending it, goes through
   XMLHttpRequest, and only for a file somebody is watching
   (withUploadShare). Everything else is sent exactly as before. */

/** 0 to 1. */
export type OnShare = (share: number) => void;

const watchers = new Map<string, OnShare>();

/** Runs an upload of the file stored at `path` and reports its share. */
export async function withUploadShare<T>(path: string, onShare: OnShare | undefined, run: () => Promise<T>): Promise<T> {
  if (!onShare) return run();
  watchers.set(path, onShare);
  try {
    return await run();
  } finally {
    watchers.delete(path);
  }
}

function addressOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

function watcherOf(address: string): OnShare | null {
  if (watchers.size === 0) return null;
  const clean = address.split('?')[0];
  for (const [path, onShare] of watchers) if (clean.endsWith(`/${path}`)) return onShare;
  return null;
}

/** Answers that may not carry a body. */
const NO_BODY = [204, 205, 304];

function send(address: string, init: RequestInit, body: FormData, onShare: OnShare): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const { signal } = init;
    const stop = () => xhr.abort();
    const end = () => signal?.removeEventListener('abort', stop);
    if (signal?.aborted) {
      reject(new DOMException('The upload was stopped.', 'AbortError'));
      return;
    }
    xhr.open(init.method ?? 'POST', address);
    new Headers(init.headers).forEach((value, name) => xhr.setRequestHeader(name, value));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onShare(Math.min(1, e.loaded / e.total));
    };
    xhr.onload = () => {
      end();
      const type = xhr.getResponseHeader('content-type');
      resolve(
        new Response(NO_BODY.includes(xhr.status) ? null : xhr.responseText, {
          status: xhr.status,
          statusText: xhr.statusText,
          headers: type ? { 'content-type': type } : undefined,
        })
      );
    };
    // The same error fetch() gives, so a dropped connection is tried again.
    xhr.onerror = () => {
      end();
      reject(new TypeError('Failed to fetch'));
    };
    xhr.onabort = () => {
      end();
      reject(new DOMException('The upload was stopped.', 'AbortError'));
    };
    signal?.addEventListener('abort', stop);
    xhr.send(body);
  });
}

/** fetch(), but a watched upload reports its share. */
export const fetchWithShare: typeof fetch = (input, init) => {
  const address = addressOf(input);
  const onShare = watcherOf(address);
  if (!onShare || !init || !(init.body instanceof FormData) || typeof XMLHttpRequest === 'undefined') return fetch(input, init);
  return send(address, init, init.body, onShare);
};
