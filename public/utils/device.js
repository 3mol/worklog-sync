const MOBILE_UA_RE =
  /iPhone|iPod|Android.*Mobile|Windows Phone|IEMobile|Opera Mini|BlackBerry|BB10|webOS|HarmonyOS.*Phone/i;

export function isMobileUserAgent(userAgent) {
  if (!userAgent) return false;
  if (/iPad/i.test(userAgent)) return false;
  return MOBILE_UA_RE.test(userAgent);
}
