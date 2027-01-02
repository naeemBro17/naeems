import { useEffect, useState } from 'react';
import { pushKey, turnOnProblem, turnOnPush } from '../lib/push';
import { sunscreenReminder, type SunscreenReminder } from '../lib/pushOwn';
import { usePush } from './usePush';
import { useToast } from './useToast';

/**
 * Fix 181: the sunscreen reminder's switch (Account and Notifications).
 * Turning it on asks the phone's own question first if nothing was allowed
 * yet; it never turns offers on. null = not shown.
 */
export function useSunscreenReminder(): { reminder: SunscreenReminder; busy: boolean; toggle: () => Promise<void> } | null {
  const { status } = usePush();
  const { showToast } = useToast();
  const [reminder, setReminder] = useState<SunscreenReminder | null>(null);
  const [busy, setBusy] = useState(false);
  const isOn = status === 'on';

  useEffect(() => {
    let live = true;
    void sunscreenReminder(pushKey()).then((r) => {
      if (live) setReminder(r);
    });
    return () => {
      live = false;
    };
  }, [isOn]);

  if (!reminder || !reminder.live) return null;

  const on = isOn && reminder.on;
  const toggle = async () => {
    setBusy(true);
    if (!isOn) {
      const result = await turnOnPush();
      if (result !== 'on') {
        setBusy(false);
        const problem = turnOnProblem(result);
        if (problem) showToast(problem, 'error');
        return;
      }
    }
    const saved = await sunscreenReminder(pushKey(), !on);
    setBusy(false);
    if (!saved || saved.on === on) {
      showToast('That did not work. Please try again in a moment.', 'error');
      return;
    }
    setReminder(saved);
    showToast(saved.on ? 'Done. We will remind you every day.' : 'Sunscreen reminder is off.');
  };
  return { reminder: { ...reminder, on }, busy, toggle };
}
