const MOBILE_UA_RE =
  /iPhone|iPod|Android.*Mobile|Windows Phone|IEMobile|Opera Mini|BlackBerry|BB10|webOS|HarmonyOS.*Phone/i;

export function isMobileUserAgent(userAgent: string | null | undefined): boolean {
  if (!userAgent) return false;
  if (/iPad/i.test(userAgent)) return false;
  return MOBILE_UA_RE.test(userAgent);
}

export function shouldRedirectToMobile(
  userAgent: string | null | undefined,
  viewParam?: string | null,
): boolean {
  if (viewParam === 'desktop') return false;
  if (viewParam === 'mobile') return true;
  return isMobileUserAgent(userAgent);
}
