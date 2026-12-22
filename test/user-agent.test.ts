import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isMobileUserAgent, shouldRedirectToMobile } from '../src/services/user-agent.js';

describe('user-agent detection', () => {
  it('detects common mobile phone user agents', () => {
    const mobileUAs = [
      // iPhone Safari
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
      // iOS Lark / Feishu
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Lark/7.12.0 Feishu/7.12.0',
      // Android Chrome
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Mobile Safari/537.36',
      // Android Lark / WeChat
      'Mozilla/5.0 (Linux; Android 13; M2012K11AC) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/116.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.47',
      'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36 Lark/7.14.1',
      // HarmonyOS Phone
      'Mozilla/5.0 (Phone; OpenHarmony 5.0; HarmonyOS Phone) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Mobile Safari/537.36',
      // iPod & legacy mobile
      'Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15',
      'Mozilla/5.0 (compatible; MSIE 10.0; Windows Phone 8.0; Trident/6.0; IEMobile/10.0)',
      'Opera/9.80 (Android; Opera Mini/7.5.33361/31.1543; U; en) Presto/2.8.119 Version/11.10',
      'Mozilla/5.0 (BB10; Touch) AppleWebKit/537.10+ (KHTML, like Gecko) Version/10.0.9.2372 Mobile Safari/537.10+',
    ];

    for (const ua of mobileUAs) {
      assert.equal(isMobileUserAgent(ua), true, `Expected mobile UA: ${ua}`);
    }
  });

  it('treats iPad, desktop browsers, desktop Lark, empty, and curl UAs as non-mobile', () => {
    const desktopUAs = [
      // iPad
      'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
      // iPad reporting both iPad and iPhone-like tokens shouldn't redirect
      'Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X) AppleWebKit/605.1.15 iPhone Mobile Safari/604.1',
      // macOS Chrome
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
      // Windows Chrome
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
      // Linux Chrome
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
      // Desktop Lark / Feishu
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Lark/7.12.0 Chrome/118.0.0.0 Electron/27.0.0 Safari/537.36',
      // Android tablet (no Mobile token)
      'Mozilla/5.0 (Linux; Android 13; SM-T870) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      // Empty / curl
      '',
      null,
      undefined,
      'curl/8.5.0',
    ];

    for (const ua of desktopUAs) {
      assert.equal(isMobileUserAgent(ua), false, `Expected non-mobile UA: ${String(ua)}`);
    }
  });

  it('respects view=desktop and view=mobile query overrides', () => {
    const iphoneUA =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
    const macUA =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';

    assert.equal(shouldRedirectToMobile(iphoneUA), true);
    assert.equal(shouldRedirectToMobile(iphoneUA, 'desktop'), false);
    assert.equal(shouldRedirectToMobile(iphoneUA, 'mobile'), true);

    assert.equal(shouldRedirectToMobile(macUA), false);
    assert.equal(shouldRedirectToMobile(macUA, 'mobile'), true);
    assert.equal(shouldRedirectToMobile(macUA, 'desktop'), false);

    assert.equal(shouldRedirectToMobile('', 'mobile'), true);
    assert.equal(shouldRedirectToMobile('', 'desktop'), false);
  });
});
