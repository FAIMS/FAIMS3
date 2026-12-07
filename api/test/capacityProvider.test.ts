// SPDX-License-Identifier: Apache-2.0
import {describe, expect, it, vi} from 'vitest';
import {
  CapacityProviderType,
  DoAppPlatformCapacityProvider,
  EcsCapacityProvider,
  FixedCapacityProvider,
  MockCapacityProvider,
  createCapacityProvider,
  prepareNewWorkerSpec,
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

  it('DO App Platform provider creates and deletes a worker app', async () => {
    let workerExists = false;
    let workerStopped = false;
    const controlPlane: DoAppWorkerControlPlane = {
      findApp: vi.fn(async appName =>
        workerExists
          ? {
              id: 'worker-app-id',
              spec: {name: appName, workers: []},
            }
          : undefined
      ),
      createApp: vi.fn(async () => {
        workerExists = true;
        return 'worker-app-id';
      }),
      deleteApp: vi.fn(async () => {
        workerExists = false;
      }),
      isWorkerStopped: vi.fn(async () => workerStopped),
      getAppSpec: vi.fn(async () => ({workers: []})),
      updateAppSpec: vi.fn(async () => undefined),
    };

    const provider = new DoAppPlatformCapacityProvider({
      config: {
        appName: 'capacity-manager-example',
        workerAppName: 'worker-app-123',
        workerName: 'spatial-worker',
      },
      controlPlane,
    });

    expect(await provider.getCapacity()).toEqual({running: 0, pending: 0});
    await provider.setDesiredCapacity(1);
    expect(await provider.getCapacity()).toEqual({running: 1, pending: 0});
    await provider.ensureCapacity(1);
    expect(controlPlane.createApp).toHaveBeenCalledOnce();
    await provider.setDesiredCapacity(0);
    expect(controlPlane.deleteApp).not.toHaveBeenCalled();
    workerStopped = true;
    await provider.setDesiredCapacity(0);
    expect(await provider.getCapacity()).toEqual({running: 0, pending: 0});
    expect(controlPlane.deleteApp).toHaveBeenCalledWith('worker-app-id');
  });

  it('prepares a new worker spec without encrypted secret env values', () => {
    const spec = prepareNewWorkerSpec({
      template: {
        name: 'capacity-manager',
        envs: [
          {key: 'PUBLIC_SETTING', type: 'GENERAL', value: 'public'},
          {key: 'COUCHDB_PASSWORD', type: 'SECRET', value: 'encrypted'},
        ],
      },
      workerName: 'spatial-worker',
      workerAppName: 'worker-app-123',
      region: 'syd',
      workerInstanceSize: 'basic-m',
      envSource: {
        COUCHDB_PASSWORD: 'plain-couch-secret',
      },
    });

    expect(spec.name).toBe('worker-app-123');
    expect(spec.workers?.[0].instanceSizeSlug).toBe('basic-m');
    expect(spec.workers?.[0].envs).toEqual([
      {key: 'PUBLIC_SETTING', type: 'GENERAL', value: 'public'},
      {key: 'COUCHDB_PASSWORD', type: 'SECRET', value: 'plain-couch-secret'},
    ]);
  });

  it('rejects worker app creation when a secret runtime value is missing', () => {
    expect(() =>
      prepareNewWorkerSpec({
        template: {
          name: 'capacity-manager',
          envs: [
            {key: 'COUCHDB_PASSWORD', type: 'SECRET', value: 'encrypted'},
          ],
        },
        workerName: 'spatial-worker',
        workerAppName: 'worker-app-123',
        region: 'syd',
        envSource: {},
      })
    ).toThrow(/Missing runtime secret env values: COUCHDB_PASSWORD/);
  });

  it('createCapacityProvider rejects DO_APP_PLATFORM without required config', () => {
    expect(() =>
      createCapacityProvider({
        type: CapacityProviderType.DO_APP_PLATFORM,
        doAppPlatform: {
          appId: 'app-123',
          workerAppName: 'worker-app-123',
          workerName: 'spatial-worker',
        },
      })
    ).toThrow(/DO API token is required/);
  });

  it('DO App Platform provider resolves app name and scales by app ID', async () => {
    let workerExists = false;
    const controlPlane: DoAppWorkerControlPlane = {
      resolveAppId: vi.fn(async () => 'app-from-name'),
      findApp: vi.fn(async appName =>
        workerExists
          ? {
              id: 'worker-app-id',
              spec: {
                name: appName,
                workers: [{name: 'spatial-worker', instanceCount: 1}],
              },
            }
          : undefined
      ),
      createApp: vi.fn(async () => {
        workerExists = true;
        return 'worker-app-id';
      }),
      deleteApp: vi.fn(async () => {
        workerExists = false;
      }),
      isWorkerStopped: vi.fn(async () => true),
      getAppSpec: vi.fn(async () => ({
        name: 'capacity-manager-example',
        workers: [{name: 'spatial-worker', instanceCount: 1}],
      })),
      updateAppSpec: vi.fn(async () => undefined),
    };
    const provider = new DoAppPlatformCapacityProvider({
      config: {
        appName: 'capacity-manager-example',
        workerAppName: 'worker-app-example',
        workerName: 'spatial-worker',
      },
      controlPlane,
    });

    await provider.setDesiredCapacity(1);
    expect(controlPlane.createApp).toHaveBeenCalledWith(
      'capacity-manager-example',
      'worker-app-example',
      'spatial-worker',
      undefined
    );
    await provider.setDesiredCapacity(0);
    expect(controlPlane.deleteApp).toHaveBeenCalledWith('worker-app-id');
  });
});
