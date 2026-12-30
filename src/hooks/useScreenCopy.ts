import { useCallback, useState } from 'react';
import { readCopy, writeCopy } from '../lib/screenCopy';

/** Fix 171: useState that starts from the last value shown under `key`. */
export function useScreenCopy<T>(key: string | null, initial: T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => readCopy<T>(key) ?? initial);
  const set = useCallback(
    (next: T) => {
      writeCopy(key, next);
      setValue(next);
    },
    [key]
  );
  return [value, set];
}
