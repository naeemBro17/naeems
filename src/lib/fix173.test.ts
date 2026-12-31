import { describe, expect, it, vi } from 'vitest';
import { detectInAppBrowser, inAppAppName, onInAppHelpRequest, reopenInChrome, requestInAppHelp } from './inAppBrowser';

const MESSENGER_ANDROID =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/128.0.6613.127 Mobile Safari/537.36 [FB_IAB/Orca-Android;FBAV/468.0.0.40.110;]';
const FACEBOOK_ANDROID =
  'Mozilla/5.0 (Linux; Android 14; SM-A546E Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/129.0.6668.81 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/484.0.0.53.109;]';
const MESSENGER_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 LightSpeed [FBAN/MessengerLiteForiOS;FBAV/462.0.0.36.106;FBBV/617418283;FBDV/iPhone14,5;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBCR/;FBID/phone;FBLC/en_US;FBOP/0]';
const FACEBOOK_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/478.0.0.41.105;FBBV/641035718;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/17.6;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]';
const INSTAGRAM_ANDROID =
  'Mozilla/5.0 (Linux; Android 13; SM-G991B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.43 Mobile Safari/537.36 Instagram 320.0.0.34.109 Android';

describe('Fix 173: the in-app box names the app the visitor is in', () => {
  it('Messenger, Facebook and Instagram are told apart', () => {
    expect(inAppAppName(MESSENGER_ANDROID)).toBe('Messenger');
    expect(inAppAppName(MESSENGER_IPHONE)).toBe('Messenger');
    expect(inAppAppName(FACEBOOK_ANDROID)).toBe('Facebook');
    expect(inAppAppName(FACEBOOK_IPHONE)).toBe('Facebook');
    expect(inAppAppName(INSTAGRAM_ANDROID)).toBe('Instagram');
  });

  it('all of them are still seen as in-app browsers, on the right platform', () => {
    expect(detectInAppBrowser(MESSENGER_ANDROID)).toEqual({ inApp: true, platform: 'android' });
    expect(detectInAppBrowser(MESSENGER_IPHONE)).toEqual({ inApp: true, platform: 'ios' });
    expect(detectInAppBrowser(INSTAGRAM_ANDROID).inApp).toBe(true);
  });
});

describe('Fix 173: Google login help only opens the sheet, it never leaves the page', () => {
  it('tells every listener once and does not touch the address', () => {
    const before = window.location.href;
    const seen = vi.fn();
    const off = onInAppHelpRequest(seen);
    requestInAppHelp();
    off();
    requestInAppHelp();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(window.location.href).toBe(before);
  });

  it('opening Chrome is a function a tap calls, nothing runs it on its own', () => {
    expect(typeof reopenInChrome).toBe('function');
    expect(reopenInChrome.length).toBe(0);
  });
});
