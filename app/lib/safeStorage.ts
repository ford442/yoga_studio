/** Best-effort localStorage helpers that never throw into React render/effects. */

/**
 * Recognises a quota failure from localStorage *or* IndexedDB. Matches by name
 * rather than `instanceof DOMException`: errors that cross a realm boundary
 * (iframes, jsdom, polyfills) are not instances of this realm's constructor.
 */
export const isQuotaExceededError = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  const { name } = error as { name?: unknown };
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') return true;
  if (typeof DOMException === 'undefined' || !(error instanceof DOMException)) return false;
  return error.code === 22 || error.code === 1014;
};

export const safeGetItem = (key: string): string | null => {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

export const safeSetItem = (key: string, value: string): boolean => {
  if (typeof window === 'undefined') return false;
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (error) {
    console.warn(`Unable to persist ${key} to localStorage.`, error);
    return false;
  }
};

export const safeRemoveItem = (key: string): void => {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore — storage may be unavailable or already cleared.
  }
};
