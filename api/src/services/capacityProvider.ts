// SPDX-License-Identifier: Apache-2.0
import {ECSClient, ListTasksCommand, RunTaskCommand} from '@aws-sdk/client-ecs';
import {
  DoAppPlatformCapacityProvider,
  DoAppWorkerControlPlaneHttp,
  prepareNewWorkerSpec,
  type DoAppPlatformCapacityProviderConfig,
  type DoAppWorkerControlPlane,
  type DoScaleRetryConfig,
} from './doCapacityProvider';

export {
  DoAppPlatformCapacityProvider,
  DoAppWorkerControlPlaneHttp,
  prepareNewWorkerSpec,
};
export type {
  DoAppPlatformCapacityProviderConfig,
  DoAppWorkerControlPlane,
  DoScaleRetryConfig,
};

export enum CapacityProviderType {
  ECS = 'ECS',
  FIXED = 'FIXED',
  MOCK = 'MOCK',
  DO_APP_PLATFORM = 'DO_APP_PLATFORM',
}

export type CapacitySnapshot = {
  running: number;
  pending: number;
};

export interface ICapacityProvider {
  readonly supportsScaleDown: boolean;
  getCapacity(): Promise<CapacitySnapshot>;
  setDesiredCapacity(desired: number): Promise<void>;
  ensureCapacity(desired: number): Promise<void>;
}

export abstract class BaseCapacityProvider implements ICapacityProvider {
  readonly supportsScaleDown = false;
  abstract getCapacity(): Promise<CapacitySnapshot>;
  abstract ensureCapacity(desired: number): Promise<void>;
  async setDesiredCapacity(desired: number): Promise<void> {
    await this.ensureCapacity(desired);
  }
}

export class FixedCapacityProvider extends BaseCapacityProvider {
  private readonly replicas: number;
  constructor({replicas}: {replicas: number}) {
    super();
    this.replicas = replicas;
  }
  async getCapacity(): Promise<CapacitySnapshot> {
    return {running: this.replicas, pending: 0};
  }
  async ensureCapacity(desired: number): Promise<void> {
    console.log(
      `[capacity] FIXED pool (${this.replicas} running); not changing capacity (wanted ${desired})`
    );
  }
}

export class MockCapacityProvider extends BaseCapacityProvider {
  readonly ensured: number[] = [];
  running: number;
  pending: number;
  constructor(running = 0, pending = 0) {
    super();
    this.running = running;
    this.pending = pending;
  }
  async getCapacity(): Promise<CapacitySnapshot> {
    return {running: this.running, pending: this.pending};
  }
  async ensureCapacity(desired: number): Promise<void> {
    this.ensured.push(desired);
    const have = this.running + this.pending;
    if (desired > have) {
      this.running += desired - have;
    }
  }
}

export interface EcsCapacityProviderConfig {
  cluster: string;
  taskDefinition: string;
  taskFamily: string;
  containerName: string;
  subnets: string[];
  securityGroups: string[];
  assignPublicIp: 'ENABLED' | 'DISABLED';
}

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

const ECS_RUN_TASK_MAX_COUNT = 10;

export class AwsEcsControlPlane implements EcsControlPlane {
  private readonly client: ECSClient;
  constructor(client: ECSClient = new ECSClient({})) {
    this.client = client;
  }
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
  async getCapacity(): Promise<CapacitySnapshot> {
    const [running, pending] = await Promise.all([
      this.countTasks('RUNNING'),
      this.countTasks('PENDING'),
    ]);
    return {running, pending};
  }
  async ensureCapacity(desired: number): Promise<void> {
    const snapshot = await this.getCapacity();
    let gap = desired - snapshot.running - snapshot.pending;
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
  ecsClient?: EcsControlPlane;
};
export type MockCapacityProviderInput = {
  type: CapacityProviderType.MOCK;
};
export type DoAppPlatformCapacityProviderInput = {
  type: CapacityProviderType.DO_APP_PLATFORM;
  doAppPlatform: DoAppPlatformCapacityProviderConfig;
  doControlPlane?: DoAppWorkerControlPlane;
  doToken?: string;
  doApiBaseUrl?: string;
  doRetry?: Pick<DoScaleRetryConfig, 'maxAttempts' | 'baseDelayMs'>;
};
export type CapacityProviderInput =
  | FixedCapacityProviderInput
  | EcsCapacityProviderInput
  | MockCapacityProviderInput
  | DoAppPlatformCapacityProviderInput;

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
        deleteIdleBufferMs:
          input.doAppPlatform.deleteIdleBufferMs ??
          5 * 60 * 1000,
      });
    }
    default: {
      const exhaustive: never = input;
      throw new Error(
        `Unsupported capacity provider type: ${String(exhaustive)}`
      );
    }
  }
}
