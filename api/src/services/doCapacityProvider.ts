// SPDX-License-Identifier: Apache-2.0
/**
 * Capacity provider implementation for Digital Ocean
 *
 * Uses the App Platform.  One small worker app runs the capacity manager script
 * and provisions a larger spatial worker app on demand.
 *
 * Since DO does not support scale to zero for workers, the capacity provider
 * must also destroy idle workers.  We wait for a configurable period after
 * observing an empty queue before removing the idle worker app.
 *
 */

import {
  createDigitalOceanClient,
  DigitalOceanApiKeyAuthenticationProvider,
  type App_spec,
  type App_spec_region,
  type App_worker_spec,
} from '@digitalocean/dots';
import {FetchRequestAdapter} from '@microsoft/kiota-http-fetchlibrary';
import type {CapacitySnapshot} from './capacityProvider';

/**
 * Our interface for controlling Digital Ocean App Platform worker apps.
 */
export interface DoAppWorkerControlPlane {
  resolveAppId?(appName: string): Promise<string>;
  findApp?(appName: string): Promise<{id: string; spec: App_spec} | undefined>;
  createApp?(
    ownerAppName: string,
    workerAppName: string,
    workerName: string,
    workerInstanceSize?: string
  ): Promise<string>;
  deleteApp?(appId: string): Promise<void>;
  getAppSpec(appId: string): Promise<App_spec>;
}
/**
 * Configuration for the Digital Ocean App Platform capacity provider.
 */
export interface DoAppPlatformCapacityProviderConfig {
  appId?: string;
  appName?: string;
  workerAppName: string;
  workerName: string;
  workerInstanceSize?: string;
  deleteIdleBufferMs?: number;
}

export type DoScaleRetryConfig = {
  maxAttempts?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * Generate the spec for a spatial worker app based on that of the current (capacity manager) app.
 * Ensures that all secrets are copied over carefully from the environment.
 * Modifies the worker size and the entry point command for the spatial worker.
 */
export function prepareNewWorkerSpec({
  template,
  workerName,
  workerAppName,
  region,
  vpc,
  workerInstanceSize,
  envSource = process.env,
}: {
  template: App_worker_spec;
  workerName: string;
  workerAppName: string;
  region?: App_spec_region;
  vpc?: App_spec['vpc'];
  workerInstanceSize?: string;
  envSource?: NodeJS.ProcessEnv;
}): App_spec {
  const missingSecrets: string[] = [];
  const envs = template.envs?.map(env => {
    if (env.type === 'SECRET') {
      const key = env.key?.trim();
      const value = key ? envSource[key]?.trim() : undefined;
      if (!key || !value) {
        if (key) missingSecrets.push(key);
      }
      return {...env, value};
    }
    return {...env};
  });
  if (missingSecrets.length > 0) {
    throw new Error(
      `Cannot create worker app '${workerAppName}'. Missing runtime secret env values: ${missingSecrets.join(', ')}`
    );
  }
  return {
    name: workerAppName,
    region,
    ...(vpc ? {vpc} : {}),
    workers: [
      {
        ...template,
        name: workerName,
        instanceCount: 1,
        ...(workerInstanceSize ? {instanceSizeSlug: workerInstanceSize} : {}),
        runCommand: 'node entrypoints/spatialWorker.js --poll',
        ...(envs ? {envs} : {}),
      },
    ],
  };
}

export class DoAppWorkerControlPlaneHttp implements DoAppWorkerControlPlane {
  private readonly client: ReturnType<typeof createDigitalOceanClient>;
  private readonly token: string;
  private readonly baseUrl: string;

  constructor({
    token,
    baseUrl = 'https://api.digitalocean.com/v2',
  }: {
    token: string;
    baseUrl?: string;
  }) {
    this.token = token;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    const authProvider = new DigitalOceanApiKeyAuthenticationProvider(token);
    const adapter = new FetchRequestAdapter(authProvider);
    adapter.baseUrl = this.baseUrl.replace(/\/v2$/, '');
    this.client = createDigitalOceanClient(adapter);
  }

  /**
   * Get the ID of a Digital Ocean app from its name.
   */
  async resolveAppId(appName: string): Promise<string> {
    try {
      const response = await this.client.v2.apps.get({
        queryParameters: {perPage: 200},
      });
      const app = response?.apps?.find(
        candidate => candidate.spec?.name === appName
      );
      if (app?.id) return app.id;
    } catch (error) {
      console.warn(
        `[capacity] DOTS app-name lookup failed for appName=${appName}; trying REST fallback`,
        error
      );
    }

    const restBaseUrl = this.baseUrl.endsWith('/v2')
      ? this.baseUrl
      : `${this.baseUrl}/v2`;
    const response = await fetch(`${restBaseUrl}/apps?per_page=200`, {
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
    });
    if (!response.ok) {
      throw new Error(
        `DO app-name lookup failed for '${appName}' (HTTP ${response.status})`
      );
    }
    const payload = (await response.json()) as {
      apps?: Array<{id?: string; spec?: {name?: string}}>;
    };
    const app = payload.apps?.find(
      candidate => candidate.spec?.name === appName
    );
    if (!app?.id) {
      throw new Error(`DO app '${appName}' was not found`);
    }
    return app.id;
  }

  /**
   * Get the app-spec for an app given it's name
   */
  async findApp(
    appName: string
  ): Promise<{id: string; spec: App_spec} | undefined> {
    const response = await this.client.v2.apps.get({
      queryParameters: {perPage: 200},
    });
    const app = response?.apps?.find(
      candidate => candidate.spec?.name === appName
    );
    if (!app?.id || !app.spec) return undefined;
    return {id: app.id, spec: app.spec};
  }

  /**
   * Create an new worker app based on the owner app's capacity-manager worker template
   * but with configured name and instance size
   */
  async createApp(
    ownerAppName: string,
    workerAppName: string,
    workerName: string,
    workerInstanceSize?: string
  ): Promise<string> {
    const owner = await this.findApp(ownerAppName);
    if (!owner) {
      throw new Error(`DO owner app '${ownerAppName}' was not found`);
    }
    const template = owner.spec.workers?.find(
      worker => worker.name === 'capacity-manager'
    );
    if (!template) {
      throw new Error(
        `DO owner app '${ownerAppName}' has no capacity-manager worker`
      );
    }
    const spec = prepareNewWorkerSpec({
      template,
      workerName,
      workerAppName,
      region: owner.spec.region ?? undefined,
      vpc: owner.spec.vpc ?? undefined,
      workerInstanceSize,
      envSource: process.env,
    });
    const response = await this.client.v2.apps.post({spec});
    if (!response?.app?.id) {
      throw new Error(`DO worker app '${workerAppName}' was not created`);
    }
    return response.app.id;
  }

  /**
   * Delete a worker app given an id
   */
  async deleteApp(appId: string): Promise<void> {
    await this.client.v2.apps.byApp_Id(appId).delete();
  }

  async getAppSpec(appId: string): Promise<App_spec> {
    const response = await this.client.v2.apps.byApp_Id(appId).get();
    const spec = response?.app?.spec;
    if (!spec) {
      throw new Error(`DO app '${appId}' has no spec in response`);
    }
    return spec;
  }
}

export class DoAppPlatformCapacityProvider {
  // DO needs to scale down as well as up explicitly
  readonly supportsScaleDown = true;
  private readonly config: DoAppPlatformCapacityProviderConfig;
  private readonly controlPlane: DoAppWorkerControlPlane;
  private readonly deleteIdleBufferMs: number;
  private readonly now: () => number;
  private emptySinceMs?: number;

  constructor({
    config,
    controlPlane,
    deleteIdleBufferMs = 5 * 60 * 1000,
    now = () => Date.now(),
  }: {
    config: DoAppPlatformCapacityProviderConfig;
    controlPlane: DoAppWorkerControlPlane;
    deleteIdleBufferMs?: number;
    now?: () => number;
  }) {
    this.config = config;
    this.controlPlane = controlPlane;
    this.deleteIdleBufferMs = Math.max(0, deleteIdleBufferMs);
    this.now = now;
  }

  async getCapacity(): Promise<CapacitySnapshot> {
    if (!this.controlPlane.findApp) {
      throw new Error('DO control plane does not support worker app lookup');
    }
    const workerApp = await this.controlPlane.findApp(
      this.config.workerAppName
    );
    return workerApp ? {running: 1, pending: 0} : {running: 0, pending: 0};
  }

  async ensureCapacity(desired: number): Promise<void> {
    if (desired <= 0) {
      await this.setDesiredCapacity(0);
      return;
    }
    this.emptySinceMs = undefined;
    await this.ensureWorkerApp();
  }

  async setDesiredCapacity(desired: number): Promise<void> {
    if (desired < 0) {
      throw new Error(`desired capacity must be >= 0 (got ${desired})`);
    }
    // if we need some capacity, then we create it by ensuring the worker app exists
    if (desired > 0) {
      this.emptySinceMs = undefined;
      await this.ensureWorkerApp();
      return;
    }
    // So now, desired capacity is zero, we work out whether to delete an existing worker app

    // For typescript type narrowing, ensure the control plane supports findApp and deleteApp
    if (!this.controlPlane.findApp || !this.controlPlane.deleteApp) {
      throw new Error('DO control plane does not support worker app deletion');
    }
    const workerApp = await this.controlPlane.findApp(
      this.config.workerAppName
    );
    // there is no existing worker, all is good
    if (!workerApp) {
      this.emptySinceMs = undefined;
      return;
    }
    // now, we have a worker, but don't delete it until we've waited a suitable idle buffer period
    const now = this.now();
    if (this.emptySinceMs === undefined) {
      this.emptySinceMs = now;
    }
    const elapsedMs = now - this.emptySinceMs;
    if (elapsedMs < this.deleteIdleBufferMs) {
      console.log(
        `[capacity] DO worker app idle appId=${workerApp.id} workerAppName=${this.config.workerAppName} elapsedMs=${elapsedMs} bufferMs=${this.deleteIdleBufferMs}; deferring deletion`
      );
      return;
    }
    // Ok, we've waited long enough. Who will rid me of this troublesome worker app?
    await this.controlPlane.deleteApp(workerApp.id);
    this.emptySinceMs = undefined;
    console.log(
      `[capacity] DO worker app deleted appId=${workerApp.id} workerAppName=${this.config.workerAppName}`
    );
  }

  // Ensure that we have a worker app running, either it is there already or we make one
  private async ensureWorkerApp(): Promise<void> {
    if (!this.controlPlane.findApp || !this.controlPlane.createApp) {
      throw new Error('DO control plane does not support worker app creation');
    }
    const existing = await this.controlPlane.findApp(this.config.workerAppName);
    if (existing) return;
    if (!this.config.appName) {
      throw new Error(
        'DO capacity config requires appName to create the worker app'
      );
    }
    const appId = await this.controlPlane.createApp(
      this.config.appName,
      this.config.workerAppName,
      this.config.workerName,
      this.config.workerInstanceSize
    );
    console.log(
      `[capacity] DO worker app created appId=${appId} workerAppName=${this.config.workerAppName} worker=${this.config.workerName}`
    );
  }
}
