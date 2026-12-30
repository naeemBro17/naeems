import { useEffect, useRef } from 'react';
import { watchPhotoShare } from '../../lib/photoShare';

interface Props {
  id: string;
  status: 'waiting' | 'uploading' | 'done';
  /** The photo's small preview, or null (then only the light cover shows). */
  preview: string | null;
}

/**
 * Fix 167: the soft cover over a photo that is going up. It is a blurred
 * copy of the photo whose lower part fades out. The cover slides up with the
 * real share that has been sent and the copy inside slides down by the same
 * amount, so only the soft fade seems to move. No line and no number.
 */
export function PhotoUploadCover({ id, status, preview }: Props) {
  const ref = useRef<HTMLSpanElement>(null);
  const isDone = status === 'done';

  useEffect(() => {
    const show = (share: number) => ref.current?.style.setProperty('--up', String(Math.round(share * 1000) / 10));
    if (isDone) {
      show(1);
      return;
    }
    return watchPhotoShare(id, show);
  }, [id, isDone]);

  return (
    <span className="ph-cover" ref={ref} data-testid={isDone ? undefined : `image-uploader-${status}`}>
      <span className="ph-cover__fade" aria-hidden="true">
        <span className="ph-cover__soft">
          {preview && <img src={preview} alt="" draggable={false} />}
          {status === 'uploading' && <i />}
        </span>
      </span>
      {!isDone && <span className="visually-hidden">{status === 'uploading' ? 'Adding…' : 'Waiting'}</span>}
    </span>
  );
}
