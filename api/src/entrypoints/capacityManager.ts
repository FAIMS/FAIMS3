// SPDX-License-Identifier: Apache-2.0
/* eslint-disable n/no-process-exit */
/**
 * Bridge between the Couch map-asset queue and worker capacity.
 *
 * Reads pending and processing jobs that already have originals and asks the configured
 * capacity provider to start workers when queue depth or job staleness says
 * there are not enough. Never stops a worker — idle workers exit on their own.
 *
 * Usage:
 *   pnpm --filter=@faims3/api capacity-manager
 *
 * Production image (WORKDIR /app/api/build/src):
 *   node entrypoints/capacityManager.js
 */

import {config} from '../buildconfig';
import {waitForCouchDBConnection} from '../couchdb';
import {summarizeSpatialBacklog} from '../couchdb/mapAssets/store';
import {
  CapacityProviderType,
  createCapacityProvider,
  type CapacityProviderInput,
} from '../services/capacityProvider';
import {reconcileCapacity} from '../spatial/reconcileCapacity';

/** Resolve after `ms` milliseconds. */
const sleep = (ms: number) =>
  new Promise<void>(resolve => {
    setTimeout(resolve, ms);
  });

function buildCapacityProviderInput(): CapacityProviderInput {
  switch (config.capacityProviderType) {
    case CapacityProviderType.FIXED:
      return {
        type: CapacityProviderType.FIXED,
        replicas: config.capacityFixedReplicas,
      };
    case CapacityProviderType.ECS:
      if (!config.capacityEcs) {
        throw new Error(
          'capacityEcs must be configured when CAPACITY_PROVIDER is ECS'
        );
      }
      return {
        type: CapacityProviderType.ECS,
        ecs: config.capacityEcs,
      };
    case CapacityProviderType.DO_APP_PLATFORM:
      if (!config.capacityDoApp) {
        throw new Error(
          'capacityDoApp must be configured when CAPACITY_PROVIDER is DO_APP_PLATFORM'
        );
      }
      return {
        type: CapacityProviderType.DO_APP_PLATFORM,
        doAppPlatform: {
          appId: config.capacityDoApp.appId,
          appName: config.capacityDoApp.appName,
          workerAppName: config.capacityDoApp.workerAppName,
          workerName: config.capacityDoApp.workerName,
          workerInstanceSize: config.capacityDoApp.workerInstanceSize,
          deleteIdleBufferMs: config.capacityDoApp.workerDeleteIdleBufferMs,
        },
        doToken: config.capacityDoApp.token,
        doApiBaseUrl: config.capacityDoApp.apiBaseUrl,
        doRetry: {
          maxAttempts: config.capacityDoApp.retryMaxAttempts,
          baseDelayMs: config.capacityDoApp.retryBaseDelayMs,
        },
      };
    case CapacityProviderType.MOCK:
      return {type: CapacityProviderType.MOCK};
  }
}

const provider = createCapacityProvider(buildCapacityProviderInput());

/** One reconcile pass: read the Couch backlog and start workers if needed. */
async function tick(): Promise<void> {
  const backlog = await summarizeSpatialBacklog();
  const result = await reconcileCapacity({
    provider,
    inFlight: backlog.inFlight,
    unclaimed: backlog.unclaimed,
    oldestUnclaimedMs: backlog.oldestUnclaimedMs,
    max: config.capacityMax,
    scaleThresholds: config.capacityScaleThresholds,
    starvationMs: config.capacityStarvationMs,
    scaleInCooldownMs: config.capacityScaleInCooldownMs,
  });
  const oldest =
    backlog.oldestUnclaimedMs === undefined
      ? '-'
      : String(backlog.oldestUnclaimedMs);
  console.log(
    `[capacity] inFlight=${backlog.inFlight} unclaimed=${backlog.unclaimed} oldestUnclaimedMs=${oldest} needed=${result.needed} ensured=${result.ensured}`
  );
}

/** Wait for Couch, then reconcile forever at `capacityReconcileMs`. */
const main = async () => {
  console.log(
    `[capacity] provider=${config.capacityProviderType} max=${config.capacityMax} scale=${config.capacityScaleThresholds.join(',')} starvationMs=${config.capacityStarvationMs} scaleInCooldownMs=${config.capacityScaleInCooldownMs} reconcileMs=${config.capacityReconcileMs}`
  );
  console.log(`Couch server: ${config.couchdbInternalUrl}`);
  const connection = await waitForCouchDBConnection();
  if (!connection.valid) {
    console.error('Cannot reach CouchDB. Aborting.');
    console.error(connection.validate_error || connection.server_msg);
    if (connection.database_errors?.length) {
      for (const e of connection.database_errors) {
        console.error(`  ${e}`);
      }
    }
    process.exit(1);
  }

  for (;;) {
    try {
      await tick();
    } catch (error) {
      console.error('[capacity] reconcile failed', error);
    }
    await sleep(config.capacityReconcileMs);
  }
};

main().catch(error => {
  console.error('capacityManager failed:', error);
  process.exit(1);
});
