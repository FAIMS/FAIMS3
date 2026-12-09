// SPDX-License-Identifier: Apache-2.0
import {describe, expect, it} from 'vitest';
import {
  refreshCookieName,
  refreshCookieUserKey,
} from '../src/authRefreshCookie';
import {parseCookieHeader} from '../src/downloadCookie';

describe('refresh cookie names', () => {
  it('derives a stable 16-character user key', () => {
    const key = refreshCookieUserKey('user-1');
    expect(key).toHaveLength(16);
    expect(key).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(refreshCookieUserKey('user-1')).toBe(key);
    expect(refreshCookieUserKey('user-2')).not.toBe(key);
  });

  it('switches between the plain and __Secure- names', () => {
    const userId = 'user-1';
    expect(refreshCookieName(userId, false)).toBe(
      `faims_rt_${refreshCookieUserKey(userId)}`
    );
    expect(refreshCookieName(userId, true)).toBe(
      `__Secure-faims_rt_${refreshCookieUserKey(userId)}`
    );
  });

  it('parses both names with the shared cookie parser', () => {
    const plain = refreshCookieName('user-1', false);
    const secure = refreshCookieName('user-2', true);
    expect(parseCookieHeader(`${plain}=abc; ${secure}=def`)).toEqual({
      [plain]: 'abc',
      [secure]: 'def',
    });
  });
});
