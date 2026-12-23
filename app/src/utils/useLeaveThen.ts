// SPDX-License-Identifier: Apache-2.0
import {useCallback, useEffect, useRef} from 'react';
import {useLocation, useNavigate} from 'react-router-dom';
import * as ROUTES from '../constants/routes';
import {parseNotebookRouteParams} from './notebookRouteParams';

/**
 * Carried in the location state of a navigation made to end or replace the
 * user's session, so that the page being left can tell it from an ordinary one.
 */
export type SessionChange = {
  /** Matches the navigation to the action waiting for it */
  id: number;
  /** What the user asked to do, as a button label, e.g. 'Log out' */
  label: string;
};

/** The session change that a navigation was made for, if any. */
export function getSessionChange(state: unknown): SessionChange | undefined {
  return (state as {sessionChange?: SessionChange} | null)?.sessionChange;
}

/**
 * Returns a function that leaves the notebook, then changes the user's session.
 *
 * Changing the session unmounts the notebook without navigating, which would
 * skip the guards that save open work. So we navigate home first, and act only
 * once we arrive. If a guard stops that navigation, the action never runs.
 *
 * Outside a notebook there is nothing to guard, so the action runs at once,
 * unless `goHome` asks to go home first anyway.
 */
export function useLeaveThen() {
  const navigate = useNavigate();
  const location = useLocation();
  const waiting = useRef<{id: number; action: () => void} | null>(null);

  useEffect(() => {
    const next = waiting.current;
    // An action left over from a stopped navigation can stay here: nothing else
    // carries its ID, so it never matches, and the next one replaces it.
    if (!next || getSessionChange(location.state)?.id !== next.id) return;
    waiting.current = null;
    next.action();
  }, [location]);

  return useCallback(
    (
      label: string,
      action: () => void,
      {goHome = false}: {goHome?: boolean} = {}
    ) => {
      if (!goHome && !parseNotebookRouteParams(location.pathname)) {
        action();
        return;
      }
      // Not a counter: browser history keeps this through a reload, when a
      // counter would start again and could match an old entry.
      const sessionChange: SessionChange = {id: Date.now(), label};
      waiting.current = {id: sessionChange.id, action};
      navigate(ROUTES.INDEX, {state: {sessionChange}});
    },
    [navigate, location.pathname]
  );
}
