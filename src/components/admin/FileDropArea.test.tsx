import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileDropArea, fileMatchesAccept } from './FileDropArea';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const png = () => new File(['x'], 'photo.png', { type: 'image/png' });
const mp4 = () => new File(['x'], 'clip.mp4', { type: 'video/mp4' });
const pdf = () => new File(['x'], 'bill.PDF', { type: 'application/pdf' });
const csv = () => new File(['x'], 'sheet.csv', { type: 'text/csv' });

describe('Fix 149: fileMatchesAccept', () => {
  it('follows the accept list', () => {
    expect(fileMatchesAccept(png(), 'image/*')).toBe(true);
    expect(fileMatchesAccept(mp4(), 'image/*')).toBe(false);
    expect(fileMatchesAccept(mp4(), 'video/mp4,video/webm')).toBe(true);
    expect(fileMatchesAccept(new File(['x'], 'a.webm', { type: 'video/webm' }), 'video/mp4')).toBe(false);
    expect(fileMatchesAccept(pdf(), '.pdf')).toBe(true);
    expect(fileMatchesAccept(new File(['x'], 'pic.avif', { type: '' }), 'image/png,.avif')).toBe(true);
    expect(fileMatchesAccept(csv(), 'image/*,application/pdf')).toBe(false);
    expect(fileMatchesAccept(csv(), '')).toBe(true);
  });
});

let container: HTMLDivElement;
let root: Root;
let onFiles: ReturnType<typeof vi.fn<(files: File[]) => void>>;
let onReplace: ReturnType<typeof vi.fn<() => void>>;

function render(props: { disabled?: boolean; accept?: string; multiple?: boolean } = {}) {
  act(() =>
    root.render(
      <FileDropArea accept={props.accept ?? 'image/*'} multiple={props.multiple} disabled={props.disabled} onFiles={onFiles} label="Upload logo" inputTestId="logo-input">
        <span className="preview">Logo</span>
        <button type="button" onClick={onReplace}>
          Replace
        </button>
      </FileDropArea>
    )
  );
}

const box = () => container.querySelector('.file-drop') as HTMLDivElement;
const input = () => container.querySelector('input[type="file"]') as HTMLInputElement;

/** A drop with files, as the browser sends it (dataTransfer.types has "Files"). */
function drop(files: File[]) {
  const dataTransfer = { files, types: ['Files'], dropEffect: 'none' };
  act(() => {
    const enter = new Event('dragenter', { bubbles: true, cancelable: true });
    Object.defineProperty(enter, 'dataTransfer', { value: dataTransfer });
    box().dispatchEvent(enter);
  });
  act(() => {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    box().dispatchEvent(event);
  });
}

function choose(files: File[]) {
  Object.defineProperty(input(), 'files', { value: files, configurable: true });
  act(() => {
    input().dispatchEvent(new Event('change', { bubbles: true }));
  });
}

beforeEach(() => {
  onFiles = vi.fn<(files: File[]) => void>();
  onReplace = vi.fn<() => void>();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('Fix 149: FileDropArea', () => {
  it('keeps the old test id on the real file input', () => {
    render();
    expect(input().dataset.testid).toBe('logo-input');
    expect(box().getAttribute('aria-label')).toBe('Upload logo');
  });

  it('choosing a file calls onFiles once', () => {
    render();
    choose([png()]);
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles.mock.calls[0][0].map((f: File) => f.name)).toEqual(['photo.png']);
  });

  it('dropping an image calls onFiles (only the first one when not multiple)', () => {
    render();
    drop([png(), new File(['y'], 'second.jpg', { type: 'image/jpeg' })]);
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles.mock.calls[0][0]).toHaveLength(1);
    expect(box().classList.contains('file-drop--over')).toBe(false);
  });

  it('dropping several with multiple passes all the allowed ones', () => {
    render({ multiple: true, accept: 'image/*,application/pdf' });
    drop([png(), pdf(), csv()]);
    expect(onFiles.mock.calls[0][0].map((f: File) => f.name)).toEqual(['photo.png', 'bill.PDF']);
  });

  it('dropping a wrong type does not call onFiles and shows the message', () => {
    render();
    drop([mp4()]);
    expect(onFiles).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('That file type is not allowed here.');
    expect(box().classList.contains('file-drop--wrong')).toBe(true);
  });

  it('a tap on the box opens the chooser, a tap on Replace inside it does not', () => {
    render();
    const click = vi.spyOn(input(), 'click').mockImplementation(() => undefined);
    act(() => {
      (container.querySelector('.preview') as HTMLElement).click();
    });
    expect(click).toHaveBeenCalledTimes(1);
    act(() => {
      (container.querySelector('button') as HTMLButtonElement).click();
    });
    expect(click).toHaveBeenCalledTimes(1);
    expect(onReplace).toHaveBeenCalledTimes(1);
  });

  it('Enter on the focused box opens the chooser', () => {
    render();
    const click = vi.spyOn(input(), 'click').mockImplementation(() => undefined);
    act(() => {
      box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('disabled blocks the tap, the drop and the keyboard', () => {
    render({ disabled: true });
    const click = vi.spyOn(input(), 'click').mockImplementation(() => undefined);
    act(() => {
      (container.querySelector('.preview') as HTMLElement).click();
      box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    drop([png()]);
    expect(click).not.toHaveBeenCalled();
    expect(onFiles).not.toHaveBeenCalled();
    expect(box().getAttribute('tabindex')).toBe('-1');
    expect(input().disabled).toBe(true);
  });
});
