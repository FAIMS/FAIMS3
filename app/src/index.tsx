// SPDX-License-Identifier: Apache-2.0

/*
 * Description:
 *  Entry point for the Fieldmark application
 */

import {registerClient} from '@faims3/data-model';
import {defineCustomElements} from '@ionic/pwa-elements/loader';
import ReactDOM from 'react-dom/client';
import App from './App';
import {config} from './buildconfig';
import './index.css';
import * as serviceWorkerRegistration from './serviceWorkerRegistration';
import {registerProjectRolesResolver, shouldDisplayRecord} from './users';
import {store} from './context/store';
import {projectByIdentity} from './context/slices/projectSlice';
import {localGetDataDb} from './utils/database';

registerProjectRolesResolver(projectId => {
  const state = store.getState();
  const activeServerId = state.auth.activeUser?.serverId;
  if (activeServerId) {
    const project = projectByIdentity(state.projects, {
      serverId: activeServerId,
      projectId,
    });
    if (project) {
      return project.effectiveRoles;
    }
  }
  for (const server of Object.values(state.projects.servers)) {
    const found = server.activated[projectId] ?? server.listed[projectId];
    if (found) {
      return found.effectiveRoles;
    }
  }
  return undefined;
});

// set up the database module @faims3/data-model with our callbacks to get databases
registerClient({
  // This will consult with the store to get the current data DB for the
  // project
  getDataDB: async (id: string) => {
    return localGetDataDb(id);
  },
  // This will determine if a record should be displayed
  shouldDisplayRecord: shouldDisplayRecord,
});

// Change the page title to configured app name
if (document.getElementsByTagName('title')[0])
  document.getElementsByTagName('title')[0].innerText = config.browserTitle;
// and the meta description tag
document
  .querySelector('meta[name=description]')
  ?.setAttribute('content', `${config.browserTitle} app`);

const root = ReactDOM.createRoot(
  document.getElementById('root') as HTMLElement
);

root.render(<App />);

//ReactDOM.render(EFooter, document.getElementById('footer')); The footer is
//already being toggeled between in footer, we don't need to call it twice.
//Keeping this here though because it'd be super useful to have a different
//front page.

// Call the element loader after the app has been rendered the first time
defineCustomElements(window);

// If you want to start measuring performance in your app, pass a function
// to log results (for example: reportWebVitals(console.log))
// or send to an analytics endpoint. Learn more: https://bit.ly/CRA-vitals
//reportWebVitals();

// If you want your app to work offline and load faster, you can change
// unregister() to register() below. Note this comes with some pitfalls.
// Learn more about service workers: https://cra.link/PWA
serviceWorkerRegistration.register();
