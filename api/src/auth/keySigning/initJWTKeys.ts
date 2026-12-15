// SPDX-License-Identifier: Apache-2.0
import {config, keyService} from '../../buildconfig';
import {jwtCouchKeyName} from '../../couchdb/startupMigrationFingerprint';

/**
 * CouchDB 3 `jwtf` supports `alg, exp, iat, iss, kid, nbf, sig, typ` (not `aud`).
 * Requiring `typ` enforces `typ === "JWT"` in `jwtf:validate_typ/2`, which rejects
 * every Mode 1 App Token (`typ: "faims-app+jwt"`) while accepting Mode 2 DB Tokens
 * (`typ: "JWT"`). Mode 1 tokens also omit `_couchdb.roles` for defense in depth.
 */
export const COUCHDB_JWT_REQUIRED_CLAIMS = 'exp, typ';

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

    // Enforce `exp` and `typ` (`typ: "JWT"`) at the CouchDB jwtf layer so Mode 1
    // application tokens (`typ: "faims-app+jwt"`) are always rejected even if
    // local.ini predates this build.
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
