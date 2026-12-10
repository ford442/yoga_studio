// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { isQuotaExceededError, safeGetItem, safeRemoveItem, safeSetItem } from '../safeStorage';

describe('safeStorage', () => {
  it('round-trips values and never throws on remove of missing keys', () => {
    localStorage.clear();
    expect(safeGetItem('missing')).toBeNull();
    expect(safeSetItem('k', 'v')).toBe(true);
    expect(safeGetItem('k')).toBe('v');
    safeRemoveItem('k');
    expect(safeGetItem('k')).toBeNull();
    safeRemoveItem('k');
  });

  it('detects quota exceeded errors', () => {
    expect(isQuotaExceededError(new DOMException('quota', 'QuotaExceededError'))).toBe(true);
    expect(isQuotaExceededError(new Error('nope'))).toBe(false);
  });

  it('detects quota errors from another realm, which fail instanceof DOMException', () => {
    // What IndexedDB polyfills, iframes and jsdom hand back.
    expect(isQuotaExceededError({ name: 'QuotaExceededError', message: 'full' })).toBe(true);
    expect(isQuotaExceededError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' })).toBe(true);
  });

  it('does not mistake unrelated values for quota errors', () => {
    for (const value of [null, undefined, 'QuotaExceededError', 22, { code: 22 }, { name: 'AbortError' }]) {
      expect(isQuotaExceededError(value)).toBe(false);
    }
    expect(isQuotaExceededError(new DOMException('nope', 'AbortError'))).toBe(false);
  });
});
