// SPDX-License-Identifier: Apache-2.0
import {describe, expect, it, vi} from 'vitest';
import {
  CapacityProviderType,
  DoAppPlatformCapacityProvider,
  EcsCapacityProvider,
  FixedCapacityProvider,
  MockCapacityProvider,
  createCapacityProvider,
  type DoAppWorkerControlPlane,
  type EcsControlPlane,
} from '../src/services/capacityProvider';

const ecsConfig = {
  cluster: 'cluster-1',
  taskDefinition: 'arn:aws:ecs:ap-southeast-2:1:task-definition/spatial:3',
  taskFamily: 'spatial',
  containerName: 'spatial-worker-container',
  subnets: ['subnet-a'],
  securityGroups: ['sg-a'],
  assignPublicIp: 'ENABLED' as const,
};

describe('capacity providers', () => {
  it('FIXED reports the configured pool and does not change it', async () => {
    const provider = new FixedCapacityProvider({replicas: 2});
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(await provider.getCapacity()).toEqual({running: 2, pending: 0});
    await provider.ensureCapacity(5);
    expect(await provider.getCapacity()).toEqual({running: 2, pending: 0});
    log.mockRestore();
  });

  it('MOCK records ensureCapacity and never scales down', async () => {
    const provider = new MockCapacityProvider(1, 0);
    await provider.ensureCapacity(3);
    expect(provider.ensured).toEqual([3]);
    expect(await provider.getCapacity()).toEqual({running: 3, pending: 0});
    await provider.ensureCapacity(1);
    expect(provider.ensured).toEqual([3, 1]);
    expect(provider.running).toBe(3);
  });

  it('ECS RunTask covers only the gap and never stops tasks', async () => {
    const runTask = vi.fn(
      async (_input: Parameters<EcsControlPlane['runTask']>[0]) => ({
        failureReasons: [] as string[],
      })
    );
    const listTasks = vi.fn(
      async (input: Parameters<EcsControlPlane['listTasks']>[0]) => {
        if (input.desiredStatus === 'RUNNING') {
          return {taskArns: ['arn:task/1']};
        }
        return {taskArns: ['arn:task/pending']};
      }
    );
    const ecs: EcsControlPlane = {listTasks, runTask};
    const provider = new EcsCapacityProvider({config: ecsConfig, ecs});

    expect(await provider.getCapacity()).toEqual({running: 1, pending: 1});
    await provider.ensureCapacity(4);
    expect(runTask).toHaveBeenCalledOnce();
    expect(runTask.mock.calls[0][0]).toMatchObject({
      cluster: 'cluster-1',
      taskDefinition: ecsConfig.taskDefinition,
      count: 2,
      containerName: 'spatial-worker-container',
      assignPublicIp: 'ENABLED',
    });

    runTask.mockClear();
    await provider.ensureCapacity(2);
    expect(runTask).not.toHaveBeenCalled();
    expect(
      listTasks.mock.calls.every(call => call[0].family === 'spatial')
    ).toBe(true);
  });

  it('createCapacityProvider constructs providers from typed input', () => {
    expect(
      createCapacityProvider({type: CapacityProviderType.FIXED})
    ).toBeInstanceOf(FixedCapacityProvider);
    expect(
      createCapacityProvider({type: CapacityProviderType.MOCK})
    ).toBeInstanceOf(MockCapacityProvider);
    expect(
      createCapacityProvider({type: CapacityProviderType.ECS, ecs: ecsConfig})
    ).toBeInstanceOf(EcsCapacityProvider);
  });

  it('DO App Platform provider reads and writes worker instanceCount', async () => {
    let spec: Record<string, unknown> = {
      workers: [{name: 'spatial-worker', instanceCount: 0}],
      services: [{name: 'api', instanceCount: 1}],
    };
    const controlPlane: DoAppWorkerControlPlane = {
      getAppSpec: vi.fn(async () => spec),
      updateAppSpec: vi.fn(async (_appId, updatedSpec) => {
        spec = updatedSpec as Record<string, unknown>;
      }),
    };

    const provider = new DoAppPlatformCapacityProvider({
      config: {appId: 'app-123', workerName: 'spatial-worker'},
      controlPlane,
    });

    expect(await provider.getCapacity()).toEqual({running: 0, pending: 0});
    await provider.setDesiredCapacity(2);
    expect(await provider.getCapacity()).toEqual({running: 2, pending: 0});
    await provider.ensureCapacity(1);
    expect(await provider.getCapacity()).toEqual({running: 2, pending: 0});
  });

  it('DO App Platform provider retries transient update conflicts', async () => {
    let spec: Record<string, unknown> = {
      workers: [{name: 'spatial-worker', instanceCount: 0}],
    };
    const updateCalls: number[] = [];
    const controlPlane: DoAppWorkerControlPlane = {
      getAppSpec: vi.fn(async () => spec),
      updateAppSpec: vi.fn(async (_appId, updatedSpec) => {
        updateCalls.push(1);
        if (updateCalls.length === 1) {
          const error = new Error('conflict');
          (error as Error & {statusCode: number}).statusCode = 409;
          throw error;
        }
        spec = updatedSpec as Record<string, unknown>;
      }),
    };

    const provider = new DoAppPlatformCapacityProvider({
      config: {appId: 'app-123', workerName: 'spatial-worker'},
      controlPlane,
      retry: {
        baseDelayMs: 0,
        sleep: async () => undefined,
      },
    });

    await provider.setDesiredCapacity(2);
    expect(await provider.getCapacity()).toEqual({running: 2, pending: 0});
    expect(updateCalls.length).toBe(2);
  });

  it('DO App Platform provider does not retry non-retryable update errors', async () => {
    const controlPlane: DoAppWorkerControlPlane = {
      getAppSpec: vi.fn(async () => ({
        workers: [{name: 'spatial-worker', instanceCount: 0}],
      })),
      updateAppSpec: vi.fn(async () => {
        throw new Error('validation failed');
      }),
    };

    const provider = new DoAppPlatformCapacityProvider({
      config: {appId: 'app-123', workerName: 'spatial-worker'},
      controlPlane,
      retry: {
        baseDelayMs: 0,
        sleep: async () => undefined,
      },
    });

    await expect(provider.setDesiredCapacity(2)).rejects.toThrow(
      /validation failed/
    );
    expect(controlPlane.updateAppSpec).toHaveBeenCalledOnce();
  });

  it('createCapacityProvider rejects DO_APP_PLATFORM without required config', () => {
    expect(() =>
      createCapacityProvider({
        type: CapacityProviderType.DO_APP_PLATFORM,
        doAppPlatform: {appId: 'app-123', workerName: 'spatial-worker'},
      })
    ).toThrow(/DO API token is required/);
  });

  it('DO App Platform provider resolves app name and scales by app ID', async () => {
    let spec: Record<string, unknown> = {
      name: 'capacity-manager-example',
      workers: [{name: 'spatial-worker', instanceCount: 1}],
    };
    const controlPlane: DoAppWorkerControlPlane = {
      resolveAppId: vi.fn(async () => 'app-from-name'),
      getAppSpec: vi.fn(async () => spec as never),
      updateAppSpec: vi.fn(async (_appId, updatedSpec) => {
        spec = updatedSpec as Record<string, unknown>;
      }),
    };
    const provider = new DoAppPlatformCapacityProvider({
      config: {
        appName: 'capacity-manager-example',
        workerName: 'spatial-worker',
      },
      controlPlane,
    });

    await provider.setDesiredCapacity(0);
    expect(controlPlane.resolveAppId).toHaveBeenCalledWith(
      'capacity-manager-example'
    );
    expect(controlPlane.getAppSpec).toHaveBeenCalledWith('app-from-name');
    expect(controlPlane.updateAppSpec).toHaveBeenCalledWith(
      'app-from-name',
      expect.anything()
    );
  });
});
