// SPDX-License-Identifier: Apache-2.0
import {ECSClient, ListTasksCommand, RunTaskCommand} from '@aws-sdk/client-ecs';
import {
  createDigitalOceanClient,
  DigitalOceanApiKeyAuthenticationProvider,
  type App_spec,
  type App_spec_region,
  type App_worker_spec,
} from '@digitalocean/dots';
import {FetchRequestAdapter} from '@microsoft/kiota-http-fetchlibrary';

/**
 * Where the capacity manager asks for spatial workers.
 *
 * `ECS` starts Fargate tasks (they exit themselves when idle).
 * `FIXED` is an always-on pool (compose / on-prem); ensure is a no-op.
 * `MOCK` records calls in memory for tests.
 * A DigitalOcean provider can be added later without changing the manager.
 */
export enum CapacityProviderType {
  ECS = 'ECS',
  FIXED = 'FIXED',
  MOCK = 'MOCK',
  DO_APP_PLATFORM = 'DO_APP_PLATFORM',
}

/** Workers that exist or are still starting. The manager must not stop them. */
export type CapacitySnapshot = {
  running: number;
  pending: number;
};

/**
 * Adds worker capacity. Implementations must not stop or replace in-flight
 * workers — idle exit is the worker's job.
 */
export interface ICapacityProvider {
  /** True when the provider can actively reduce capacity (for example to zero). */
  readonly supportsScaleDown: boolean;
  getCapacity(): Promise<CapacitySnapshot>;
  /**
   * Set target worker capacity. Providers that do not support scale-down may
   * treat lower values as a no-op.
   */
  setDesiredCapacity(desired: number): Promise<void>;
  /**
   * Ensure at least `desired` workers exist. A no-op when that many are
   * already running or pending. Must not scale down.
   */
  ensureCapacity(desired: number): Promise<void>;
}

/**
 * Abstract base for capacity providers.
 */
export abstract class BaseCapacityProvider implements ICapacityProvider {
  readonly supportsScaleDown: boolean = false;

  abstract getCapacity(): Promise<CapacitySnapshot>;
  abstract ensureCapacity(desired: number): Promise<void>;

  /**
   * Default implementation for scale-up-only providers.
   * Providers that support scale-down should override this.
   */
  async setDesiredCapacity(desired: number): Promise<void> {
    await this.ensureCapacity(desired);
  }
}

/** Always-on pool. `ensureCapacity` does not start or stop anything. */
export interface FixedCapacityProviderConfig {
  /** Replica count reported by {@link FixedCapacityProvider.getCapacity}. */
  replicas: number;
}

/**
 * Fixed pool (docker compose, on-prem). The workers are already running.
 */
export class FixedCapacityProvider extends BaseCapacityProvider {
  private readonly replicas: number;

  constructor({replicas}: FixedCapacityProviderConfig) {
    super();
    this.replicas = replicas;
  }

  /** Report the configured replica count as already running. */
  async getCapacity(): Promise<CapacitySnapshot> {
    return {running: this.replicas, pending: 0};
  }

  /** Log the request; a FIXED pool is already running. */
  async ensureCapacity(desired: number): Promise<void> {
    console.log(
      `[capacity] FIXED pool (${this.replicas} running); not changing capacity (wanted ${desired})`
    );
  }
}

/**
 * In-memory provider for tests. `ensureCapacity` raises `running` up to
 * `desired` and never lowers it.
 */
export class MockCapacityProvider extends BaseCapacityProvider {
  /** Every `ensureCapacity` argument, including no-op calls. */
  readonly ensured: number[] = [];
  running: number;
  pending: number;

  constructor(running = 0, pending = 0) {
    super();
    this.running = running;
    this.pending = pending;
  }

  /** Current in-memory running/pending counts. */
  async getCapacity(): Promise<CapacitySnapshot> {
    return {running: this.running, pending: this.pending};
  }

  /** Raise `running` up to `desired`; never lowers it. */
  async ensureCapacity(desired: number): Promise<void> {
    this.ensured.push(desired);
    const have = this.running + this.pending;
    if (desired > have) {
      this.running += desired - have;
    }
  }
}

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
  isWorkerStopped?(appId: string, workerName: string): Promise<boolean>;
  getAppSpec(appId: string): Promise<App_spec>;
  updateAppSpec(appId: string, spec: App_spec): Promise<void>;
}

export interface DoAppPlatformCapacityProviderConfig {
  appId?: string;
  appName?: string;
  workerAppName: string;
  workerName: string;
  workerInstanceSize?: string;
}

export type DoScaleRetryConfig = {
  maxAttempts?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number) =>
  new Promise<void>(resolve => {
    setTimeout(resolve, ms);
  });

export function prepareNewWorkerSpec({
  template,
  workerName,
  workerAppName,
  region,
  workerInstanceSize,
  envSource = process.env,
}: {
  template: App_worker_spec;
  workerName: string;
  workerAppName: string;
  region?: App_spec_region;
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
    workers: [
      {
        ...template,
        name: workerName,
        instanceCount: 1,
        ...(workerInstanceSize
          ? {instanceSizeSlug: workerInstanceSize}
          : {}),
        runCommand: 'node entrypoints/spatialWorker.js --poll',
        ...(envs ? {envs} : {}),
      },
    ],
  };
}

/**
 * Minimal DigitalOcean App Platform API adapter for capacity control.
 */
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
      workerInstanceSize,
      envSource: process.env,
    });
    const response = await this.client.v2.apps.post({spec});
    if (!response?.app?.id) {
      throw new Error(`DO worker app '${workerAppName}' was not created`);
    }
    return response.app.id;
  }

  async deleteApp(appId: string): Promise<void> {
    await this.client.v2.apps.byApp_Id(appId).delete();
  }

  async isWorkerStopped(
    appId: string,
    workerName: string
  ): Promise<boolean> {
    const response =
      await this.client.v2.apps.byApp_Id(appId).instances.get();
    const workerInstances =
      response?.instances?.filter(
        instance => instance.componentName === workerName
      ) ?? [];
    return workerInstances.length === 0;
  }

  async getAppSpec(appId: string): Promise<App_spec> {
    const response = await this.client.v2.apps.byApp_Id(appId).get();
    const spec = response?.app?.spec;
    if (!spec) {
      throw new Error(`DO app '${appId}' has no spec in response`);
    }
    return spec;
  }

  async updateAppSpec(appId: string, spec: App_spec): Promise<void> {
    await this.client.v2.apps.byApp_Id(appId).put({spec});
  }
}

/**
 * Capacity provider backed by a DigitalOcean App Platform worker component.
 * Capacity is interpreted as the worker component instance count.
 */
export class DoAppPlatformCapacityProvider extends BaseCapacityProvider {
  readonly supportsScaleDown = true;
  private readonly config: DoAppPlatformCapacityProviderConfig;
  private readonly controlPlane: DoAppWorkerControlPlane;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private resolvedAppId?: string;

  constructor({
    config,
    controlPlane,
    retry = {},
  }: {
    config: DoAppPlatformCapacityProviderConfig;
    controlPlane: DoAppWorkerControlPlane;
    retry?: DoScaleRetryConfig;
  }) {
    super();
    this.config = config;
    this.controlPlane = controlPlane;
    this.maxAttempts = Math.max(1, retry.maxAttempts ?? 3);
    this.baseDelayMs = Math.max(0, retry.baseDelayMs ?? 250);
    this.sleep = retry.sleep ?? defaultSleep;
  }

  async getCapacity(): Promise<CapacitySnapshot> {
    if (!this.controlPlane.findApp) {
      throw new Error('DO control plane does not support worker app lookup');
    }
    const workerApp = await this.controlPlane.findApp(this.config.workerAppName);
    return workerApp ? {running: 1, pending: 0} : {running: 0, pending: 0};
  }

  async ensureCapacity(desired: number): Promise<void> {
    if (desired <= 0) {
      await this.setDesiredCapacity(0);
      return;
    }
    await this.ensureWorkerApp();
  }

  async setDesiredCapacity(desired: number): Promise<void> {
    if (desired < 0) {
      throw new Error(`desired capacity must be >= 0 (got ${desired})`);
    }
    if (desired === 0) {
      if (
        !this.controlPlane.findApp ||
        !this.controlPlane.deleteApp ||
        !this.controlPlane.isWorkerStopped
      ) {
        throw new Error(
          'DO control plane does not support safe worker app deletion'
        );
      }
      const workerApp = await this.controlPlane.findApp(this.config.workerAppName);
      if (workerApp) {
        const stopped = await this.controlPlane.isWorkerStopped(
          workerApp.id,
          this.config.workerName
        );
        if (!stopped) {
          console.log(
            `[capacity] DO worker app still running appId=${workerApp.id} worker=${this.config.workerName}; deferring deletion`
          );
          return;
        }
        await this.controlPlane.deleteApp(workerApp.id);
        console.log(
          `[capacity] DO worker app deleted appId=${workerApp.id} workerAppName=${this.config.workerAppName}`
        );
      }
      return;
    }
    await this.ensureWorkerApp();
  }

  private async ensureWorkerApp(): Promise<void> {
    if (!this.controlPlane.findApp || !this.controlPlane.createApp) {
      throw new Error(
        'DO control plane does not support worker app creation'
      );
    }
    const existing = await this.controlPlane.findApp(this.config.workerAppName);
    if (existing) return;
    const ownerAppName = this.config.appName;
    if (!ownerAppName) {
      throw new Error(
        'DO capacity config requires appName to create the worker app'
      );
    }
    const appId = await this.controlPlane.createApp(
      ownerAppName,
      this.config.workerAppName,
      this.config.workerName,
      this.config.workerInstanceSize
    );
    console.log(
      `[capacity] DO worker app created appId=${appId} workerAppName=${this.config.workerAppName} worker=${this.config.workerName}`
    );
  }

  private async scaleWithRetry(desired: number): Promise<void> {
    const appId = await this.resolveAppId();
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      const spec = await this.controlPlane.getAppSpec(appId);
      const current = this.workerInstanceCount(spec);
      if (current === desired) return;
      const updated = this.withWorkerInstanceCount(spec, desired);
      try {
        await this.controlPlane.updateAppSpec(appId, updated);
        console.log(
          `[capacity] DO scale update applied appId=${appId} worker=${this.config.workerName} current=${current} desired=${desired} attempt=${attempt}`
        );
        return;
      } catch (error) {
        const status = this.readStatusCode(error);
        const retryable = this.isRetryableDoError(error);
        if (!retryable || attempt === this.maxAttempts) {
          console.error(
            `[capacity] DO scale update failed appId=${appId} worker=${this.config.workerName} desired=${desired} attempt=${attempt} status=${status ?? 'unknown'} retryable=${retryable}`,
            error
          );
          throw error;
        }
        lastError = error;
        const delayMs = this.backoffMs(attempt);
        console.warn(
          `[capacity] DO scale update retry appId=${appId} worker=${this.config.workerName} desired=${desired} attempt=${attempt}/${this.maxAttempts} status=${status ?? 'unknown'} delayMs=${delayMs}`
        );
        await this.sleep(delayMs);
      }
    }
    throw new Error(
      `DO scaling exhausted retries for app '${appId}' worker '${this.config.workerName}' to desired=${desired}: ${String(lastError)}`
    );
  }

  private async resolveAppId(): Promise<string> {
    if (this.resolvedAppId) return this.resolvedAppId;
    if (this.config.appId) {
      this.resolvedAppId = this.config.appId;
      return this.resolvedAppId;
    }
    if (!this.config.appName) {
      throw new Error('DO capacity config requires appId or appName');
    }
    if (!this.controlPlane.resolveAppId) {
      throw new Error(
        'DO control plane cannot resolve appName without resolveAppId'
      );
    }
    this.resolvedAppId = await this.controlPlane.resolveAppId(
      this.config.appName
    );
    console.log(
      `[capacity] DO resolved appName=${this.config.appName} appId=${this.resolvedAppId}`
    );
    return this.resolvedAppId;
  }

  private backoffMs(attempt: number): number {
    return this.baseDelayMs * 2 ** (attempt - 1);
  }

  private isRetryableDoError(error: unknown): boolean {
    const status = this.readStatusCode(error);
    if (status !== undefined) {
      return status === 409 || status === 429 || status >= 500;
    }
    const message = this.readErrorMessage(error).toLowerCase();
    return (
      message.includes('409') ||
      message.includes('429') ||
      message.includes('rate limit') ||
      message.includes('too many requests') ||
      message.includes('timeout') ||
      message.includes('temporar')
    );
  }

  private readStatusCode(error: unknown): number | undefined {
    if (!error || typeof error !== 'object') return undefined;
    const record = error as Record<string, unknown>;
    const candidates = [
      record.responseStatusCode,
      record.statusCode,
      record.status,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'number' && Number.isInteger(candidate)) {
        return candidate;
      }
    }
    return undefined;
  }

  private readErrorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    if (!error) return '';
    return String(error);
  }

  private workerInstanceCount(spec: App_spec): number {
    const worker = this.workerComponent(spec);
    const value = worker.instanceCount ?? 1;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new Error(
        `DO worker '${this.config.workerName}' has invalid instanceCount`
      );
    }
    return value;
  }

  private withWorkerInstanceCount(spec: App_spec, desired: number): App_spec {
    const workers = this.workers(spec);
    const copiedWorkers = workers.map(worker => ({...worker}));
    const index = copiedWorkers.findIndex(
      worker => worker.name === this.config.workerName
    );
    if (index < 0) {
      throw new Error(`DO worker '${this.config.workerName}' not found`);
    }
    copiedWorkers[index].instanceCount = desired;
    return {...spec, workers: copiedWorkers};
  }

  private workerComponent(spec: App_spec): App_worker_spec {
    const workers = this.workers(spec);
    const worker = workers.find(w => w.name === this.config.workerName);
    if (!worker) {
      throw new Error(`DO worker '${this.config.workerName}' not found`);
    }
    return worker;
  }

  private workers(spec: App_spec): App_worker_spec[] {
    if (!spec.workers) {
      throw new Error(`DO app '${this.config.appId}' has no worker components`);
    }
    return spec.workers;
  }
}

/** ECS RunTask settings. Scale-down is worker idle-exit, not StopTask. */
export interface EcsCapacityProviderConfig {
  /** Cluster name or ARN. */
  cluster: string;
  /** Task definition ARN (family:revision) passed to RunTask. */
  taskDefinition: string;
  /** Task definition family used to list running and pending tasks. */
  taskFamily: string;
  /** Container name inside the task definition (RunTask override). */
  containerName: string;
  subnets: string[];
  securityGroups: string[];
  assignPublicIp: 'ENABLED' | 'DISABLED';
}

/**
 * Narrow ECS surface so tests can fake ListTasks / RunTask.
 * There is no stop or update-service method on purpose.
 */
export interface EcsControlPlane {
  listTasks(input: {
    cluster: string;
    family: string;
    desiredStatus: 'RUNNING' | 'PENDING';
    nextToken?: string;
  }): Promise<{taskArns?: string[]; nextToken?: string}>;

  runTask(input: {
    cluster: string;
    taskDefinition: string;
    count: number;
    containerName: string;
    subnets: string[];
    securityGroups: string[];
    assignPublicIp: 'ENABLED' | 'DISABLED';
  }): Promise<{failureReasons: string[]}>;
}

/** ECS allows at most 10 tasks per RunTask call. */
const ECS_RUN_TASK_MAX_COUNT = 10;

/**
 * AWS SDK adapter. Starts drain workers with RunTask. Does not call
 * StopTask or UpdateService.
 */
export class AwsEcsControlPlane implements EcsControlPlane {
  private readonly client: ECSClient;

  constructor(client: ECSClient = new ECSClient({})) {
    this.client = client;
  }

  /** List RUNNING or PENDING tasks for one family (paginated). */
  async listTasks(input: {
    cluster: string;
    family: string;
    desiredStatus: 'RUNNING' | 'PENDING';
    nextToken?: string;
  }): Promise<{taskArns?: string[]; nextToken?: string}> {
    const page = await this.client.send(
      new ListTasksCommand({
        cluster: input.cluster,
        family: input.family,
        desiredStatus: input.desiredStatus,
        nextToken: input.nextToken,
      })
    );
    return {taskArns: page.taskArns, nextToken: page.nextToken};
  }

  /** Start Fargate tasks. Failures are returned, not thrown. */
  async runTask(input: {
    cluster: string;
    taskDefinition: string;
    count: number;
    containerName: string;
    subnets: string[];
    securityGroups: string[];
    assignPublicIp: 'ENABLED' | 'DISABLED';
  }): Promise<{failureReasons: string[]}> {
    const result = await this.client.send(
      new RunTaskCommand({
        cluster: input.cluster,
        taskDefinition: input.taskDefinition,
        count: input.count,
        launchType: 'FARGATE',
        networkConfiguration: {
          awsvpcConfiguration: {
            subnets: input.subnets,
            securityGroups: input.securityGroups,
            assignPublicIp: input.assignPublicIp,
          },
        },
        overrides: {
          containerOverrides: [
            {
              name: input.containerName,
              command: ['node', 'entrypoints/spatialWorker.js', '--poll'],
            },
          ],
        },
      })
    );
    return {
      failureReasons: (result.failures ?? [])
        .map(failure => failure.reason || failure.arn || 'RunTask failed')
        .filter((reason): reason is string => reason.length > 0),
    };
  }
}

/**
 * Starts Fargate drain workers when the queue is deeper than the tasks
 * already running or pending. Never stops a task.
 */
export class EcsCapacityProvider extends BaseCapacityProvider {
  private readonly config: EcsCapacityProviderConfig;
  private readonly ecs: EcsControlPlane;

  constructor({
    config,
    ecs = new AwsEcsControlPlane(),
  }: {
    config: EcsCapacityProviderConfig;
    ecs?: EcsControlPlane;
  }) {
    super();
    this.config = config;
    this.ecs = ecs;
  }

  /** Count RUNNING and PENDING tasks for the worker family. */
  async getCapacity(): Promise<CapacitySnapshot> {
    const [running, pending] = await Promise.all([
      this.countTasks('RUNNING'),
      this.countTasks('PENDING'),
    ]);
    return {running, pending};
  }

  /** RunTask enough new workers to close the gap; never stops existing ones. */
  async ensureCapacity(desired: number): Promise<void> {
    const snapshot = await this.getCapacity();
    let gap = desired - snapshot.running - snapshot.pending;
    if (gap <= 0) {
      return;
    }
    while (gap > 0) {
      const count = Math.min(gap, ECS_RUN_TASK_MAX_COUNT);
      const result = await this.ecs.runTask({
        cluster: this.config.cluster,
        taskDefinition: this.config.taskDefinition,
        count,
        containerName: this.config.containerName,
        subnets: this.config.subnets,
        securityGroups: this.config.securityGroups,
        assignPublicIp: this.config.assignPublicIp,
      });
      if (result.failureReasons.length > 0) {
        throw new Error(
          `ECS RunTask failed: ${result.failureReasons.join('; ')}`
        );
      }
      gap -= count;
    }
  }

  /** Paginated ListTasks count for one desired status. */
  private async countTasks(
    desiredStatus: 'RUNNING' | 'PENDING'
  ): Promise<number> {
    let total = 0;
    let nextToken: string | undefined;
    do {
      const page = await this.ecs.listTasks({
        cluster: this.config.cluster,
        family: this.config.taskFamily,
        desiredStatus,
        nextToken,
      });
      total += page.taskArns?.length ?? 0;
      nextToken = page.nextToken;
    } while (nextToken);
    return total;
  }
}

export type FixedCapacityProviderInput = {
  type: CapacityProviderType.FIXED;
  replicas?: number;
};

export type EcsCapacityProviderInput = {
  type: CapacityProviderType.ECS;
  ecs: EcsCapacityProviderConfig;
  /** Optional test double for ECS calls. */
  ecsClient?: EcsControlPlane;
};

export type MockCapacityProviderInput = {
  type: CapacityProviderType.MOCK;
};

export type DoAppPlatformCapacityProviderInput = {
  type: CapacityProviderType.DO_APP_PLATFORM;
  doAppPlatform: DoAppPlatformCapacityProviderConfig;
  /** Optional test double for DO App Platform calls. */
  doControlPlane?: DoAppWorkerControlPlane;
  /** DO API token used by the default HTTP control-plane implementation. */
  doToken?: string;
  /** Override base URL for DO API tests/mocks. */
  doApiBaseUrl?: string;
  /** Optional retry tuning for DO scale operations. */
  doRetry?: Pick<DoScaleRetryConfig, 'maxAttempts' | 'baseDelayMs'>;
};

export type CapacityProviderInput =
  | FixedCapacityProviderInput
  | EcsCapacityProviderInput
  | MockCapacityProviderInput
  | DoAppPlatformCapacityProviderInput;

/**
 * Creates the capacity provider selected by env / the caller.
 * @throws Error if DO is selected without a token and no custom control plane is provided.
 */
export function createCapacityProvider(
  input: CapacityProviderInput
): ICapacityProvider {
  switch (input.type) {
    case CapacityProviderType.ECS:
      return new EcsCapacityProvider({
        config: input.ecs,
        ...(input.ecsClient ? {ecs: input.ecsClient} : {}),
      });
    case CapacityProviderType.FIXED:
      return new FixedCapacityProvider({replicas: input.replicas ?? 1});
    case CapacityProviderType.MOCK:
      return new MockCapacityProvider();
    case CapacityProviderType.DO_APP_PLATFORM: {
      const controlPlane =
        input.doControlPlane ??
        (() => {
          if (!input.doToken) {
            throw new Error(
              'DO API token is required when CAPACITY_PROVIDER is DO_APP_PLATFORM'
            );
          }
          return new DoAppWorkerControlPlaneHttp({
            token: input.doToken,
            ...(input.doApiBaseUrl ? {baseUrl: input.doApiBaseUrl} : {}),
          });
        })();
      return new DoAppPlatformCapacityProvider({
        config: input.doAppPlatform,
        controlPlane,
        ...(input.doRetry ? {retry: input.doRetry} : {}),
      });
    }
    default:
      const _exhaustive: never = input;
      throw new Error(
        `Unsupported capacity provider type: ${String(_exhaustive)}`
      );
  }
}
