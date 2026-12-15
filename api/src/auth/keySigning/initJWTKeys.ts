// SPDX-License-Identifier: Apache-2.0
import {DB_TOKEN_AUDIENCE} from '@faims3/data-model';
import {config, keyService} from '../../buildconfig';
import {jwtCouchKeyName} from '../../couchdb/startupMigrationFingerprint';

export const COUCHDB_JWT_REQUIRED_CLAIMS = `exp, {aud, "${DB_TOKEN_AUDIENCE}"}`;

export async function initialiseJWTKey(): Promise<void> {
  // don't try to do this if we're testing
  if (config.runningUnderTest) return;
  try {
    // Get current public key
    const signingKey = await keyService.getSigningKey();

    // Ensure new lines are encoded properly in the config file
    const publicKey = signingKey.publicKeyString
      .replace(/\r/g, '')
      .replace(/\n/g, '\\n');

    // _local means referencing the specific node to which this URL references -
    // if in clustering situation would need to be more careful
    const couchdbConfigBase = `${config.couchdbInternalUrl}/_node/_local/_config`;

    // rsa:kid format
    const keyName = jwtCouchKeyName(signingKey.kid);

    // basic auth header (fetch has no equivalent of axios' auth option)
    const {username, password} = config.localCouchdbAuth;
    const authHeader =
      'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');

    // use the couch DB config API to put the updated jwt_keys/rsa:kid value
    const response = await fetch(
      `${couchdbConfigBase}/jwt_keys/${encodeURIComponent(keyName)}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: authHeader,
        },
        body: JSON.stringify(publicKey),
      }
    );

    if (!response.ok) {
      const body = await response.text();
      throw new Error(
        `CouchDB responded with status ${response.status}: ${body}`
      );
    }

    // Enforce Mode 2 DB token audience at the CouchDB JWT auth layer so Mode 1
    // application tokens are always rejected even if local.ini predates this build.
    const claimsResponse = await fetch(
      `${couchdbConfigBase}/jwt_auth/required_claims`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: authHeader,
        },
        body: JSON.stringify(COUCHDB_JWT_REQUIRED_CLAIMS),
      }
    );

    if (!claimsResponse.ok) {
      const body = await claimsResponse.text();
      throw new Error(
        `CouchDB jwt_auth/required_claims update failed with status ${claimsResponse.status}: ${body}`
      );
    }

    console.log(
      '[db-initialisation] JWT public key and required_claims configured in CouchDB'
    );
  } catch (error) {
    console.error('[db-initialisation] JWT key configuration error:', error);
    throw new Error('Failed to configure JWT public key in CouchDB');
  }
}
