import { useSyncExternalStore } from 'react';
import { pushState, subscribePush, type PushState } from '../lib/push';

/** Fix 174: whether notifications are on for this phone (lib/push.ts). */
export function usePush(): PushState {
  return useSyncExternalStore(subscribePush, pushState);
}
