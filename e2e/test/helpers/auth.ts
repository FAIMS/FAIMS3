/**
 * Shared login/logout helpers for app, web (Control Centre), and Conductor.
 */
import {browser, $} from '@wdio/globals';
import API_Login from '../pageobjects/api-login.ts';
import LoginPage from '../pageobjects/app-signin.ts';
import {
  getAppUrl,
  getConductorUrl,
  getPersona,
  getWebUrl,
  type Credentials,
  type PersonaKey,
} from './env.ts';
import {byTestId} from './selectors.ts';
import {waitForTestId, waitForUrl} from './wait.ts';

type CdpBrowser = WebdriverIO.Browser & {
  sendCommandAndGetResult?: (
    cmd: string,
    params: Record<string, unknown>
  ) => Promise<unknown>;
};

let seenSessionId: string | null = null;
let sessionClean = false;

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url.replace(/\/$/, '');
  }
}

/**
 * Reset browser auth + storage state between tests or persona switches without
 * killing and relaunching Chrome.
 *
 * On desktop Chrome (CDP available), clears cookies and all origin storage
 * (localStorage, IndexedDB/PouchDB, CacheStorage, ServiceWorkers) across the
 * app, web, and Conductor origins in ~15ms instead of ~1.2s for reloadSession().
 * On a brand-new untouched WDIO session (or one already cleared at about:blank),
 * returns immediately.
 * Falls back to `browser.reloadSession()` on mobile / non-CDP drivers.
 */
export async function resetBrowserSession(): Promise<void> {
  const isMobile =
    browser.isMobile ||
    process.env.PLATFORM === 'android' ||
    process.env.PLATFORM === 'ios';
  const driver = browser as CdpBrowser;

  if (isMobile || typeof driver.sendCommandAndGetResult !== 'function') {
    await browser.reloadSession();
    return;
  }

  const currentSessionId = browser.sessionId ?? null;
  const currentUrl = await browser.getUrl().catch(() => '');
  const isBlankUrl =
    currentUrl === '' ||
    currentUrl === 'data:,' ||
    currentUrl === 'about:blank';

  // Fresh WDIO session or already reset at about:blank — skip redundant CDP clears.
  if (
    currentSessionId &&
    isBlankUrl &&
    (seenSessionId !== currentSessionId || sessionClean)
  ) {
    seenSessionId = currentSessionId;
    sessionClean = true;
    return;
  }
  seenSessionId = currentSessionId;
  sessionClean = false;

  // Clear sessionStorage on the current HTTP origin before tearing down the page.
  if (currentUrl.startsWith('http://') || currentUrl.startsWith('https://')) {
    await browser
      .execute(() => {
        try {
          sessionStorage.clear();
        } catch {
          // ignore
        }
      })
      .catch(() => {});
  }

  // Navigate to about:blank first so active SPAs, PouchDB/IndexedDB handles,
  // and CouchDB longpoll requests close cleanly before wiping storage.
  if (currentUrl !== 'about:blank') {
    await browser.url('about:blank');
  }

  const origins = [
    ...new Set([
      originOf(getAppUrl()),
      originOf(getWebUrl()),
      originOf(getConductorUrl()),
    ]),
  ];

  await Promise.all([
    driver.sendCommandAndGetResult('Network.clearBrowserCookies', {}),
    ...origins.map(origin =>
      driver.sendCommandAndGetResult('Storage.clearDataForOrigin', {
        origin,
        storageTypes: 'all',
      })
    ),
    driver
      .sendCommandAndGetResult('Emulation.clearGeolocationOverride', {})
      .catch(() => {}),
  ]);
  sessionClean = true;
}

export function persona(key: PersonaKey): Credentials {
  return getPersona(key);
}

/**
 * Log in via Conductor local auth form (must already be on /login with redirect).
 *
 * Do NOT call API_Login.open() before this — that would navigate away from the
 * current URL (which already contains the correct ?redirect= parameter set by
 * the server / caller).
 */
export async function submitConductorLogin(user: Credentials): Promise<void> {
  await API_Login.waitForPageLoad();
  if (!(await API_Login.isLocalAuthAvailable())) {
    throw new Error('Local auth form not available on Conductor login page');
  }
  await API_Login.enterEmail(user.email);
  await API_Login.enterPassword(user.password);
  await API_Login.clickLogin();
}

/**
 * Open Conductor login (optionally with redirect) and authenticate.
 */
export async function loginConductor(
  user: Credentials,
  options: {redirect?: string} = {}
): Promise<void> {
  const redirect = options.redirect;
  const path = redirect
    ? `/login?redirect=${encodeURIComponent(redirect)}`
    : '/login';
  // Conductor is on :8080 — navigate absolutely
  const conductorBase = process.env.CONDUCTOR_URL || 'http://localhost:8080';
  await browser.url(`${conductorBase.replace(/\/$/, '')}${path}`);
  await submitConductorLogin(user);
}

/**
 * Request a real Conductor exchange-token redirect URL via `POST /auth/local`.
 * Avoids loading the SPA twice just to bounce to Conductor's HTML form and
 * type credentials on non-auth feature specs, while still exercising the full
 * backend auth + exchangeToken + frontend token-exchange pipeline.
 */
async function requestExchangeRedirectUrl(
  user: Credentials,
  redirect: string
): Promise<string | null> {
  const conductorBase = getConductorUrl().replace(/\/$/, '');
  const body = new URLSearchParams({
    action: 'login',
    email: user.email,
    password: user.password,
    redirect,
  });
  const res = await fetch(`${conductorBase}/auth/local`, {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body: body.toString(),
    redirect: 'manual',
  });
  const location = res.headers.get('location');
  if (
    res.status >= 300 &&
    res.status < 400 &&
    location &&
    location.includes('exchangeToken=')
  ) {
    return location;
  }
  return null;
}

/**
 * Wait for TanStack Router beforeLoad (token exchange) and React render.
 *
 * Mobile viewports use an off-canvas Sheet for the sidebar; data-sidebar="sidebar"
 * is only in the DOM when that sheet is open. The protected layout <main> is
 * always rendered once auth + token exchange complete — wait on that.
 */
async function waitForWebAuthenticatedShell(webUrl: string): Promise<void> {
  await browser.waitUntil(
    async () => {
      const url = await browser.getUrl();
      return (
        url.startsWith(webUrl) &&
        !url.includes('exchangeToken') &&
        (await $('main').isExisting())
      );
    },
    {
      timeout: 15000,
      timeoutMsg: 'Expected authenticated dashboard (main content) after login',
    }
  );
}

/**
 * Full browser UI Control Centre login: dashboard → Conductor redirect →
 * form submit → exchangeToken → main. Used by login/smoke specs that
 * specifically verify the Conductor redirect & form UI.
 *
 * Flow:
 *  1. Navigate to the dashboard root → triggers redirect to API login.
 *  2. Fill credentials on the Conductor form (preserving ?redirect=).
 *  3. Wait for redirect back with ?exchangeToken=...&serverId=...
 *  4. Wait for TanStack Router beforeLoad (token exchange) and React render.
 */
export async function loginWebViaUi(user: Credentials): Promise<void> {
  const webUrl = getWebUrl();
  // Navigate to dashboard root (absolute URL — baseUrl may be app or web).
  await browser.url(webUrl);

  // The protected route redirects unauthenticated users to the API login page.
  await waitForUrl('/login', {
    timeout: 15000,
    timeoutMsg:
      'Expected redirect to API login page after navigating to the dashboard',
  });

  await submitConductorLogin(user);

  // After a successful login the API redirects back with ?exchangeToken=...
  await browser.waitUntil(
    async () => (await browser.getUrl()).startsWith(webUrl),
    {
      timeout: 15000,
      timeoutMsg: 'Expected redirect back to the web dashboard after login',
    }
  );

  // Wait for the TanStack Router beforeLoad (token exchange) and React render.
  await waitForWebAuthenticatedShell(webUrl);
}

/**
 * Control Centre login: authenticate via Conductor `/auth/local` and navigate
 * directly to the dashboard exchangeToken callback so TanStack Router runs the
 * real token exchange and mounts `<main>`. Falls back to the full UI flow if
 * the API does not return an exchangeToken redirect.
 */
export async function loginWeb(user: Credentials): Promise<void> {
  const webUrl = getWebUrl();
  const redirectTarget = `${webUrl.replace(/\/$/, '')}/`;
  const exchangeUrl = await requestExchangeRedirectUrl(
    user,
    redirectTarget
  ).catch(() => null);

  if (!exchangeUrl) {
    await loginWebViaUi(user);
    return;
  }

  await browser.url(exchangeUrl);
  await waitForWebAuthenticatedShell(webUrl);
}

export async function loginWebPersona(key: PersonaKey): Promise<void> {
  await loginWeb(getPersona(key));
}

export async function loginWebPersonaViaUi(key: PersonaKey): Promise<void> {
  await loginWebViaUi(getPersona(key));
}

/**
 * Write an expired Control Centre session on the web origin without logging
 * in. Uses Vite's `/@vite/client` so the SPA router does not bounce us to
 * Conductor before `localStorage` is set.
 */
export async function seedExpiredWebSession(user: {
  email: string;
  hasLocalProfile: boolean;
}): Promise<void> {
  const webUrl = getWebUrl();
  await browser.url(`${webUrl}/@vite/client`);
  await browser.execute(
    (payload: {email: string; hasLocalProfile: boolean}) => {
      localStorage.setItem(
        'user',
        JSON.stringify({
          user: {
            id: payload.email,
            name: 'E2E',
            email: payload.email,
            isVerified: true,
            hasLocalProfile: payload.hasLocalProfile,
          },
          token: 'expired.invalid.token',
          refreshToken: '',
          decodedToken: null,
        })
      );
    },
    user
  );
}

/**
 * Conductor redirects to `/auth-return/?exchangeToken=...&serverId=...`. Do not
 * treat that as "logged in": a later full navigation (e.g. AppNotebooksPage.open)
 * aborts the in-flight exchange and leaves the session on /signin/. Mirror
 * loginWeb — wait until exchangeToken is gone and the authenticated shell is up.
 */
async function waitForAppAuthenticatedWorkspace(appUrl: string): Promise<void> {
  await browser.waitUntil(
    async () => {
      const url = await browser.getUrl();
      return (
        url.startsWith(appUrl) &&
        !url.includes('exchangeToken') &&
        !url.includes('/auth-return') &&
        !url.includes('/signin') &&
        ((await byTestId('app-notebooks-heading').isExisting()) ||
          (await byTestId('app-nav-user-menu').isExisting()))
      );
    },
    {
      timeout: 20000,
      timeoutMsg:
        'Expected authenticated app workspace after exchangeToken handling',
    }
  );
}

/**
 * Full browser UI Fieldmark app login: /signin → Sign in → Conductor →
 * auth-return → workspace. Used by login/smoke specs that verify the sign-in UI.
 */
export async function loginAppViaUi(user: Credentials): Promise<void> {
  const appUrl = getAppUrl();
  await LoginPage.open();
  await LoginPage.clickSignIn();
  await API_Login.waitForPageLoad();
  await submitConductorLogin(user);

  await browser.waitUntil(
    async () => (await browser.getUrl()).startsWith(appUrl),
    {
      timeout: 20000,
      timeoutMsg: 'Expected redirect back to the app after Conductor login',
    }
  );

  await waitForAppAuthenticatedWorkspace(appUrl);
}

/**
 * Fieldmark app login: authenticate via Conductor `/auth/local` and navigate
 * directly to `/auth-return?exchangeToken=...&serverId=...` so the app runs
 * the real token exchange and mounts the workspace in a single SPA boot.
 * Falls back to the full UI flow on mobile or if direct exchange fails.
 */
export async function loginApp(user: Credentials): Promise<void> {
  const isMobile =
    browser.isMobile ||
    process.env.PLATFORM === 'android' ||
    process.env.PLATFORM === 'ios';
  if (isMobile) {
    await loginAppViaUi(user);
    return;
  }

  const appUrl = getAppUrl();
  const redirectTarget = `${appUrl.replace(/\/$/, '')}/auth-return`;
  const exchangeUrl = await requestExchangeRedirectUrl(
    user,
    redirectTarget
  ).catch(() => null);

  if (!exchangeUrl) {
    await loginAppViaUi(user);
    return;
  }

  await browser.url(exchangeUrl);
  await waitForAppAuthenticatedWorkspace(appUrl);
}

export async function loginAppPersona(key: PersonaKey): Promise<void> {
  await loginApp(getPersona(key));
}

export async function loginAppPersonaViaUi(key: PersonaKey): Promise<void> {
  await loginAppViaUi(getPersona(key));
}

/**
 * Best-effort logout for Control Centre (user menu).
 * Opens the user dropdown first — `web-nav-logout` is a Radix DropdownMenuItem
 * and is only mounted while the menu is open. Falls back to clearing
 * cookies/storage + navigating away (web origin only; Conductor session on
 * :8080 may survive — prefer the UI path).
 */
export async function logoutWeb(): Promise<void> {
  const webUrl = getWebUrl();
  try {
    const menu = byTestId('web-nav-user-menu');
    await menu.waitForClickable({timeout: 5000});
    await menu.click();
    const logout = await waitForTestId('web-nav-logout', {timeout: 5000});
    await logout.waitForClickable({timeout: 5000});
    await logout.click();
    return;
  } catch {
    // fall through
  }
  await browser.deleteCookies();
  await browser.execute(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await browser.url(webUrl);
}

/**
 * Best-effort app logout / session clear.
 */
export async function logoutApp(): Promise<void> {
  await browser.deleteCookies();
  try {
    await browser.execute(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
  } catch {
    // ignore
  }
  await browser.url(`${getAppUrl()}/signin/`);
}
