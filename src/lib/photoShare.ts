/* Fix 167: how far each new photo is (0 to 1), by the photo's id. Kept
   outside React: the tile moves its own cover, so the whole product form is
   not drawn again many times a second. */

const shares = new Map<string, number>();
const listeners = new Map<string, (share: number) => void>();

export function setPhotoShare(id: string, share: number): void {
  shares.set(id, share);
  listeners.get(id)?.(share);
}

export function forgetPhotoShare(id: string): void {
  shares.delete(id);
}

/** Tells the share now and at every change. Returns the way to stop. */
export function watchPhotoShare(id: string, onShare: (share: number) => void): () => void {
  listeners.set(id, onShare);
  onShare(shares.get(id) ?? 0);
  return () => {
    if (listeners.get(id) === onShare) listeners.delete(id);
  };
}
