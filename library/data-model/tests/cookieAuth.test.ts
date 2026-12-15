// SPDX-License-Identifier: Apache-2.0
import {
  AUTH_MODE_HEADER,
  COOKIE_AUTH_MODE,
  CookieAuthHttpError,
  createSingleFlight,
  parseCookieExchangeResponse,
  parseCookieRefreshResponse,
  postCookieAuthExchange,
  postCookieAuthRefresh,
  putCookieAuthLogout,
} from '../src';

describe('createSingleFlight', () => {
  it('coalesces concurrent calls sharing a key and isolates distinct keys', async () => {
    const sf = createSingleFlight();
    let callsA = 0;
    let callsB = 0;

    const runA = () =>
      sf.run('a', async () => {
        callsA += 1;
        await new Promise(resolve => setTimeout(resolve, 15));
        return 'res-a';
      });
    const runB = () =>
      sf.run('b', async () => {
        callsB += 1;
        await new Promise(resolve => setTimeout(resolve, 15));
        return 'res-b';
      });

    const [a1, a2, b1] = await Promise.all([runA(), runA(), runB()]);
    expect(a1).toBe('res-a');
    expect(a2).toBe('res-a');
    expect(b1).toBe('res-b');
    expect(callsA).toBe(1);
    expect(callsB).toBe(1);

    // Subsequent call after settlement starts a fresh request.
    expect(await runA()).toBe('res-a');
    expect(callsA).toBe(2);
  });

  it('evicts the entry after rejection so callers can retry', async () => {
    const sf = createSingleFlight();
    let attempt = 0;
    const run = () =>
      sf.run('k', async () => {
        attempt += 1;
        if (attempt === 1) throw new Error('boom');
        return 'recovered';
      });

    await expect(run()).rejects.toThrow('boom');
    expect(await run()).toBe('recovered');
    expect(attempt).toBe(2);
  });

  it('clear() drops pending keys without affecting already-running promises', async () => {
    const sf = createSingleFlight();
    let calls = 0;
    const p1 = sf.run('k', async () => {
      const id = ++calls;
      await new Promise(resolve => setTimeout(resolve, 15));
      return id;
    });
    sf.clear();
    const p2 = sf.run('k', async () => {
      return ++calls;
    });
    expect(await p1).toBe(1);
    expect(await p2).toBe(2);
  });
});

describe('cookie auth response parsers', () => {
  it('accepts valid exchange and refresh payloads', () => {
    expect(parseCookieExchangeResponse({accessToken: 'jwt-1'})).toBe('jwt-1');
    expect(parseCookieRefreshResponse({token: 'jwt-2'})).toBe('jwt-2');
  });

  it('rejects null, primitives, and arrays instead of throwing TypeError on `in`', () => {
    for (const invalid of [null, undefined, 'str', 42, true, []]) {
      expect(() => parseCookieExchangeResponse(invalid)).toThrow(
        /invalid authentication response body/i
      );
      expect(() => parseCookieRefreshResponse(invalid)).toThrow(
        /invalid authentication response body/i
      );
    }
  });

  it('rejects any response carrying a refreshToken key', () => {
    expect(() =>
      parseCookieExchangeResponse({accessToken: 'jwt', refreshToken: 'secret'})
    ).toThrow(/refresh token/i);
    expect(() =>
      parseCookieExchangeResponse({accessToken: 'jwt', refreshToken: ''})
    ).toThrow(/refresh token/i);
    expect(() =>
      parseCookieRefreshResponse({token: 'jwt', refreshToken: 'secret'})
    ).toThrow(/refresh token/i);
  });

  it('rejects responses missing the expected access token field', () => {
    expect(() => parseCookieExchangeResponse({})).toThrow(/access token/i);
    expect(() => parseCookieRefreshResponse({})).toThrow(/access token/i);
  });
});

describe('cookie auth transport', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('postCookieAuthExchange sends cookie headers, credentials, and coalesces via singleFlight', async () => {
    const sf = createSingleFlight();
    const fetchMock = jest.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
      return new Response(JSON.stringify({accessToken: 'ex-jwt'}), {
        status: 200,
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const [a, b] = await Promise.all([
      postCookieAuthExchange({
        apiUrl: 'http://api.test',
        exchangeToken: 'handoff-1',
        singleFlight: sf,
      }),
      postCookieAuthExchange({
        apiUrl: 'http://api.test',
        exchangeToken: 'handoff-1',
        singleFlight: sf,
      }),
    ]);

    expect(a).toBe('ex-jwt');
    expect(b).toBe('ex-jwt');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe('http://api.test/api/auth/exchange');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect((init.headers as Record<string, string>)[AUTH_MODE_HEADER]).toBe(
      COOKIE_AUTH_MODE
    );
    expect(init.body).toBe(JSON.stringify({exchangeToken: 'handoff-1'}));
  });

  it('postCookieAuthRefresh throws CookieAuthHttpError with response on non-OK status', async () => {
    global.fetch = jest.fn(
      async () => new Response('nope', {status: 401})
    ) as unknown as typeof fetch;

    await expect(
      postCookieAuthRefresh({apiUrl: 'http://api.test', username: 'ada'})
    ).rejects.toBeInstanceOf(CookieAuthHttpError);

    try {
      await postCookieAuthRefresh({apiUrl: 'http://api.test'});
      throw new Error('Expected postCookieAuthRefresh to reject');
    } catch (err) {
      expect(err).toBeInstanceOf(CookieAuthHttpError);
      expect((err as CookieAuthHttpError).response.status).toBe(401);
    }
  });

  it('putCookieAuthLogout sends optional Bearer header and username body', async () => {
    const fetchMock = jest.fn(async () => new Response(null, {status: 200}));
    global.fetch = fetchMock as unknown as typeof fetch;

    await putCookieAuthLogout({
      apiUrl: 'http://api.test',
      username: 'ada',
      accessToken: 'jwt-1',
    });
    await putCookieAuthLogout({
      apiUrl: 'http://api.test',
      username: 'ada',
    });

    const firstInit = (
      fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    )[1];
    expect((firstInit.headers as Record<string, string>).Authorization).toBe(
      'Bearer jwt-1'
    );
    expect(firstInit.body).toBe(JSON.stringify({username: 'ada'}));

    const secondInit = (
      fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    )[1];
    expect(
      (secondInit.headers as Record<string, string>).Authorization
    ).toBeUndefined();
  });
});
