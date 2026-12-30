import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type ChangeEvent,
  type WheelEvent,
} from 'react';
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { IMAGE_ACCEPT, isAcceptedImageType, MAX_IMAGE_BYTES, withImageType } from '../../lib/imageResize';
import type { FormImage } from '../../types';
import { FileDropArea } from './FileDropArea';
import { PhotoUploadCover } from './PhotoUploadCover';
import '../../styles/fix167-photos.css';

interface ImageUploaderProps {
  /** Current images in display order (existing URLs and pending files). */
  images: FormImage[];
  onAddFiles: (files: File[]) => void;
  onRemove: (id: string) => void;
  /** Called with the whole list in its new order after a drag. */
  onReorder: (next: FormImage[]) => void;
  /** True while images are uploading to Supabase Storage. */
  isUploading: boolean;
  /** Upload failure message (with retry handled by re-submitting the form). */
  uploadError: string | null;
  /** Batch 62: 'tiles' = big square tiles in a grid (Edit product: 8 a row
   *  on a computer, 3 on a phone) with a "+ Add photos" tile; 'row' = the
   *  scrolling row (default). */
  layout?: 'row' | 'tiles';
  /** Fix 72.9: try one failed photo again (its tile's Try again). */
  onRetryUpload?: (id: string) => void;
  /** Fix 72.9: "Adding photo 3 of 10" while new photos go up one at a time. */
  uploadProgress?: { current: number; total: number } | null;
}

/** Batch 33: a finger holds this long before a thumbnail lifts, so a normal
 *  swipe still scrolls the row. */
const TOUCH_HOLD_MS = 200;

/** Fix 167: the upload cover's last slide (450 ms) and a little more. */
const COVER_LEAVES_MS = 550;

/** The row only moves sideways — keep the lifted thumbnail on its line. */
const horizontalOnly: Modifier = ({ transform }) => ({ ...transform, y: 0 });

/** Adds a retry marker so a fresh copy is asked for instead of the one
 *  that just failed. */
function withRetry(url: string, attempt: number): string {
  if (attempt === 0) return url;
  return `${url}${url.includes('?') ? '&' : '?'}retry=${attempt}`;
}

interface ThumbProps {
  image: FormImage;
  index: number;
  count: number;
  onRemove: (id: string) => void;
  /** Fix 72.9: try a failed photo again. */
  onRetryUpload?: (id: string) => void;
}

/**
 * One thumbnail. It owns its preview: a just-picked file gets one local
 * object-URL for as long as this thumbnail exists (kept across reorders and
 * new additions, released only when it is removed or the editor closes);
 * a saved photo tries its small copy, then the full photo. If nothing
 * loads, a calm placeholder with Retry — never the browser's broken icon.
 */
function SortableThumb({ image, index, count, onRemove, onRetryUpload }: ThumbProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: image.id, disabled: count < 2 });

  const [candidate, setCandidate] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const isPending = image.file !== null;

  // Fix 156: a new photo shows its small preview once the queue has made it
  // (until then, or if it cannot be made, the plain neutral block). The
  // full-size file is never shown. A new picture to show starts clean.
  useEffect(() => {
    setFailed(false);
    setCandidate(0);
  }, [isPending, image.previewUrl]);

  const candidates: string[] = isPending
    ? image.previewUrl
      ? [image.previewUrl]
      : []
    : [image.thumbUrl, image.url].filter((u): u is string => Boolean(u));
  const current = candidates[candidate];
  const src = current ? (isPending ? current : withRetry(current, attempt)) : null;

  // Fix 167: the small preview stays under the stored copy, so the tile does
  // not go empty while that copy loads. (Its address is given back by then,
  // but a picture already on the screen stays.)
  const [under, setUnder] = useState<string | null>(null);
  useEffect(() => {
    if (image.previewUrl) setUnder(image.previewUrl);
  }, [image.previewUrl]);

  // The soft cover stays a moment after the end, to slide away.
  const isGoing = image.status === 'waiting' || image.status === 'uploading';
  const wasGoing = useRef(isGoing);
  const [isLeaving, setIsLeaving] = useState(false);
  useEffect(() => {
    if (isGoing) {
      wasGoing.current = true;
      return;
    }
    if (!wasGoing.current || image.status !== 'done') return;
    wasGoing.current = false;
    setIsLeaving(true);
    const timer = window.setTimeout(() => setIsLeaving(false), COVER_LEAVES_MS);
    return () => window.clearTimeout(timer);
  }, [isGoing, image.status]);
  const coverStatus = image.status === 'waiting' || image.status === 'uploading' ? image.status : isLeaving ? 'done' : null;

  const handleError = () => {
    if (candidate + 1 < candidates.length) setCandidate(candidate + 1);
    else setFailed(true);
  };

  const retry = () => {
    setFailed(false);
    setCandidate(0);
    setAttempt((n) => n + 1);
  };

  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  // Fix 72.9 / 167: a photo that could not be added stays as a tile with the
  // reason, Try again and ×.
  if (image.status === 'failed') {
    const name = image.file?.name ?? `Photo ${index + 1}`;
    return (
      <li
        ref={setNodeRef}
        className="image-uploader__item image-uploader__item--failed"
        style={style}
        data-testid="image-uploader-failed"
        data-image-id={image.id}
      >
        <span className="ph-fail__t">Upload failed</span>
        <span className="ph-fail__why" title={image.error ?? undefined}>
          {image.error ?? 'Could not be added.'}
        </span>
        <button
          type="button"
          className="ph-fail__again"
          onClick={() => onRetryUpload?.(image.id)}
          aria-label={`Try adding ${name} again`}
          data-testid="image-uploader-try-again"
        >
          Try again
        </button>
        <button
          type="button"
          className="image-uploader__remove"
          onClick={() => onRemove(image.id)}
          aria-label={`Remove ${name}`}
          data-testid="image-uploader-remove-failed"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      </li>
    );
  }

  return (
    <li
      ref={(node) => {
        setNodeRef(node);
        setActivatorNodeRef(node);
      }}
      className={`image-uploader__item${under ? ' image-uploader__item--new' : ''}${isDragging ? ' image-uploader__item--dragging' : ''}`}
      style={style}
      data-testid="image-uploader-item"
      data-image-id={image.id}
      onContextMenu={(e) => e.preventDefault()}
      {...attributes}
      {...listeners}
      aria-label={
        count > 1
          ? `Image ${index + 1} of ${count}${index === 0 ? ', main image' : ''}. Press space to move it, then the arrow keys.`
          : `Image 1${index === 0 ? ', main image' : ''}`
      }
    >
      {failed || !src ? (
        <div className="image-uploader__placeholder" data-testid="image-uploader-placeholder">
          {failed && !isPending ? (
            <button
              type="button"
              className="image-uploader__retry"
              onClick={retry}
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              aria-label={`Image ${index + 1} did not load — retry`}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M20 12a8 8 0 1 1-2.34-5.66" />
                <path d="M20 4v5h-5" />
              </svg>
              <span>Retry</span>
            </button>
          ) : null}
        </div>
      ) : (
        <img
          key={src}
          src={src}
          alt={`Product image ${index + 1}`}
          className="image-uploader__thumb"
          draggable={false}
          onError={handleError}
        />
      )}
      {under && <img className="image-uploader__under" src={under} alt="" draggable={false} />}
      {coverStatus && <PhotoUploadCover id={image.id} status={coverStatus} preview={under} />}
      {index === 0 && <span className="image-uploader__main-tag">Main</span>}
      {image.status === 'done' && (
        <span className="image-uploader__done" data-testid="image-uploader-done" role="img" aria-label="Uploaded">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        </span>
      )}
      <button
        type="button"
        className="image-uploader__remove"
        onClick={() => onRemove(image.id)}
        onMouseDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        aria-label={`Remove image ${index + 1}`}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M18 6L6 18M6 6l12 12" />
        </svg>
      </button>
    </li>
  );
}

export function ImageUploader({
  images,
  onAddFiles,
  onRemove,
  onReorder,
  isUploading,
  uploadError,
  layout = 'row',
  onRetryUpload,
  uploadProgress = null,
}: ImageUploaderProps) {
  const tiles = layout === 'tiles';

  const inputRef = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [isFileOver, setIsFileOver] = useState(false);

  // Batch 33: one standard library (dnd-kit) for every way of reordering —
  // mouse on PC (moves after 6 px, so a click is still a click), a finger
  // held ~200 ms on a phone (a quick swipe still scrolls the row), and the
  // keyboard (space, arrows, space). It auto-scrolls the row at its edges.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: TOUCH_HOLD_MS, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = images.findIndex((img) => img.id === active.id);
    const to = images.findIndex((img) => img.id === over.id);
    if (from === -1 || to === -1) return;
    onReorder(arrayMove(images, from, to));
  };

  const acceptFiles = (files: File[]) => {
    if (files.length === 0) return;
    const rejected: string[] = [];
    const accepted: File[] = [];
    for (const file of files) {
      if (!isAcceptedImageType(file)) {
        rejected.push(`'${file.name}' is not a JPG, PNG, WebP, AVIF or GIF image.`);
      } else if (file.size > MAX_IMAGE_BYTES) {
        rejected.push(`'${file.name}' exceeds 10MB.`);
      } else {
        accepted.push(withImageType(file));
      }
    }
    setFileError(rejected.length > 0 ? rejected.join(' ') : null);
    if (accepted.length > 0) onAddFiles(accepted);
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setIsFileOver(false);
    acceptFiles(Array.from(e.dataTransfer.files));
  };

  const handleInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    acceptFiles(Array.from(e.target.files ?? []));
    e.target.value = '';
  };

  // Files dragged in from the desktop (PC). Reordering never uses the
  // browser's own drag-and-drop, so the two can't get in each other's way.
  const fileDropProps = {
    onDragOver: (e: DragEvent<HTMLElement>) => {
      e.preventDefault();
      setIsFileOver(true);
    },
    onDragLeave: () => setIsFileOver(false),
    onDrop: handleDrop,
  };

  // A plain vertical mouse wheel does nothing to a horizontally-scrolling
  // row by default, so a mouse user with no trackpad could not reach the
  // rest of it. Redirect vertical wheel delta into horizontal scroll.
  // Touch scrolling never fires wheel events, so this is desktop-only.
  const handleWheel = (e: WheelEvent<HTMLUListElement>) => {
    if (e.deltaY === 0) return;
    e.currentTarget.scrollLeft += e.deltaY;
  };

  return (
    <div className={tiles ? 'image-uploader image-uploader--tiles' : 'image-uploader'}>
      {images.length === 0 ? (
        // Fix 149: the shared admin drop box (drop on a computer, one big
        // tap area on a phone); its files go through the same checks.
        <FileDropArea
          accept={IMAGE_ACCEPT}
          multiple
          onFiles={acceptFiles}
          label="Upload product images"
          className="image-uploader__drop"
        >
        <div className="image-uploader__dropzone">
          <svg
            className="image-uploader__icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <path d="M21 15l-5-5L5 21" />
          </svg>
          <p className="image-uploader__sub-hint">JPG, PNG, WebP or AVIF, max 10MB each</p>
        </div>
        </FileDropArea>
      ) : (
        <>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={tiles ? [] : [horizontalOnly]}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={images.map((img) => img.id)} strategy={tiles ? rectSortingStrategy : horizontalListSortingStrategy}>
              <ul
                className={tiles ? 'image-uploader__grid pform-photos' : 'image-uploader__grid'}
                aria-label={tiles ? 'Product images' : 'Product images — scroll to see more'}
                onWheel={tiles ? undefined : handleWheel}
                {...fileDropProps}
              >
                {images.map((image, index) => (
                  <SortableThumb
                    key={image.id}
                    image={image}
                    index={index}
                    count={images.length}
                    onRemove={(id) => {
                      setFileError(null);
                      onRemove(id);
                    }}
                    onRetryUpload={onRetryUpload}
                  />
                ))}
                <li className="image-uploader__item image-uploader__item--add">
                  <button
                    type="button"
                    className={`image-uploader__add${isFileOver ? ' image-uploader__add--active' : ''}`}
                    onClick={() => inputRef.current?.click()}
                    aria-label={tiles ? 'Add photos' : 'Add more images'}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      aria-hidden="true"
                    >
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                    <span>{tiles ? 'Add photos' : 'Add'}</span>
                  </button>
                </li>
              </ul>
            </SortableContext>
          </DndContext>
          {images.length > 1 && (
            <p className="image-uploader__sub-hint image-uploader__order-hint">
              Hold and drag a photo to reorder. The first one is the main photo.
            </p>
          )}
        </>
      )}

      <input
        ref={inputRef}
        type="file"
        accept={IMAGE_ACCEPT}
        multiple
        onChange={handleInputChange}
        className="visually-hidden"
        aria-label="Choose product image files"
      />

      {uploadProgress && (
        <p className="image-uploader__sub-hint image-uploader__queue" role="status" data-testid="image-uploader-progress">
          Adding photo {uploadProgress.current} of {uploadProgress.total}
        </p>
      )}

      {isUploading && (
        <div
          className="upload-progress"
          role="progressbar"
          aria-label="Uploading images"
        >
          <div className="upload-progress__bar" />
        </div>
      )}

      {(fileError || uploadError) && (
        <p className="form-error" role="alert">
          {fileError ?? uploadError}
        </p>
      )}
    </div>
  );
}
