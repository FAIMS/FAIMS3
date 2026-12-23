/**
 * Synth-level assertions for optional couch-auth-proxy wiring.
 * Uses a minimal stack (no frontend bundling) so CI can verify ALB / env / SG.
 */
import * as cdk from 'aws-cdk-lib';
import {Match, Template} from 'aws-cdk-lib/assertions';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sm from 'aws-cdk-lib/aws-secretsmanager';
import {parseBuildConfig} from '@faims3/build-config';
import {EC2CouchDB} from '../lib/components/couch-db';
import {CouchAuthProxy} from '../lib/components/couch-auth-proxy';
import {FaimsConductor} from '../lib/components/conductor';
import {FaimsNetworking} from '../lib/components/networking';
import {ConductorConfigSchema} from '../lib/config';

type WireOptions = {
  /** When true, deploy proxy and detach Couch from public ALB */
  proxyEnabled: boolean;
};

function wireMinimalStack(options: WireOptions): Template {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, 'ProxyStack', {
    env: {account: '123456789012', region: 'ap-southeast-2'},
  });

  const hz = route53.HostedZone.fromHostedZoneAttributes(stack, 'hz', {
    hostedZoneId: 'Z1234567890',
    zoneName: 'example.com',
  });
  const cert = acm.Certificate.fromCertificateArn(
    stack,
    'cert',
    'arn:aws:acm:ap-southeast-2:123456789012:certificate/11111111-1111-1111-1111-111111111111'
  );
  const networking = new FaimsNetworking(stack, 'networking', {
    certificate: cert,
  });
  const cookieSecret = new sm.Secret(stack, 'cookie', {
    generateSecretString: {passwordLength: 16, excludePunctuation: true},
  });
  const mapAssetBucket = new s3.Bucket(stack, 'maps');

  const baseDomain = 'example.com';
  const domainCouch = `couch.${baseDomain}`;
  const domainConductor = `conductor.${baseDomain}`;

  const couchDb = new EC2CouchDB(stack, 'couch-db', {
    vpc: networking.vpc,
    instanceType: 't3.small',
    certificate: cert,
    domainName: domainCouch,
    baseDomain,
    hz,
    sharedBalancer: networking.sharedBalancer,
    dataVolumeSize: 20,
    couchVersionTag: '3.3.3',
    cookieSecret,
    attachToPublicAlb: !options.proxyEnabled,
  });

  let couchPublicEndpoint = couchDb.couchEndpoint;
  let proxy: CouchAuthProxy | undefined;
  if (options.proxyEnabled) {
    proxy = new CouchAuthProxy(stack, 'couch-auth-proxy', {
      vpc: networking.vpc,
      sharedBalancer: networking.sharedBalancer,
      domainName: domainCouch,
      baseDomain,
      certificate: cert,
      couchInternalUrl: couchDb.internalEndpoint,
      couchAdminSecret: couchDb.passwordSecret,
      couchSecurityGroup: couchDb.securityGroup,
      corsOrigins: ['https://faims.example.com', 'https://web.example.com'],
      image: 'ghcr.io/peterbaker0/couch-auth-proxy',
      imageTag: '2.1.0',
      cpu: 512,
      memory: 1024,
      desiredCount: 2,
      couchInternalPort: couchDb.internalPort,
    });
    couchPublicEndpoint = proxy.publicEndpoint;
  }

  const conductorConfig = ConductorConfigSchema.parse({
    conductorDockerImage: 'ghcr.io/faims/faims3-api',
    conductorDockerImageTag: 'latest',
    cpu: 512,
    memory: 1024,
    localhostWhitelist: false,
    autoScaling: {
      desiredCapacity: 1,
      minCapacity: 1,
      maxCapacity: 2,
      targetCpuUtilization: 70,
      targetMemoryUtilization: 70,
      scaleInCooldown: 60,
      scaleOutCooldown: 60,
    },
  });

  const coreConfig = parseBuildConfig({
    identity: {serverId: 'test-issuer'},
    auth: {jwtIss: 'https://issuer.example'},
    email: {
      emailServiceType: 'SMTP',
      emailFromAddress: 'notify@example.com',
      emailFromName: 'FAIMS',
      testEmailAddress: 'admin@example.com',
    },
  });

  const conductor = new FaimsConductor(stack, 'conductor', {
    vpc: networking.vpc,
    certificate: cert,
    domainName: domainConductor,
    privateKeySecretArn:
      'arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:pk-AbCdEf',
    hz,
    couchDbAdminSecret: couchDb.passwordSecret,
    couchDBEndpoint: couchPublicEndpoint,
    couchDBInternalUrl: couchDb.internalEndpoint,
    couchAuthProxyEnabled: options.proxyEnabled,
    couchAuthProxyInternalUrl: proxy?.internalEndpoint,
    couchDBPort: couchDb.exposedPort,
    webAppPublicUrl: 'https://faims.example.com',
    appId: 'FAIMS',
    sharedBalancer: networking.sharedBalancer,
    config: conductorConfig,
    coreConfig,
    cookieSecret,
    webUrl: 'https://web.example.com',
    smtpCredsArn:
      'arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:smtp-AbCdEf',
    mapAssetBucket,
    localhostWhitelist: false,
  });

  couchDb.wireConductor(conductor);

  if (proxy) {
    proxy.wireConductor(conductor);
  }

  return Template.fromStack(stack);
}

function conductorEnv(template: Template): Record<string, unknown> {
  const tasks = template.findResources('AWS::ECS::TaskDefinition');
  const conductor = Object.values(tasks).find(
    (td: {
      Properties?: {
        ContainerDefinitions?: Array<{
          Image?: string;
          Environment?: Array<{Name: string; Value: unknown}>;
        }>;
      };
    }) =>
      td.Properties?.ContainerDefinitions?.some(c =>
        c.Image?.includes('faims3-api')
      )
  ) as {
    Properties: {
      ContainerDefinitions: Array<{
        Image?: string;
        Environment?: Array<{Name: string; Value: unknown}>;
      }>;
    };
  };
  const env = conductor.Properties.ContainerDefinitions.find(c =>
    c.Image?.includes('faims3-api')
  )!.Environment!;
  return Object.fromEntries(env.map(e => [e.Name, e.Value]));
}

describe('couch-auth-proxy CDK wiring (enabled)', () => {
  const template = wireMinimalStack({proxyEnabled: true});

  it('registers ALB host rule to proxy TG health path, not Couch :5984', () => {
    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', {
      Port: 8000,
      HealthCheckPath: '/_couch-auth-proxy/health',
      Matcher: {HttpCode: '200'},
    });

    const tgs = template.findResources(
      'AWS::ElasticLoadBalancingV2::TargetGroup'
    );
    const couchInstanceTg = Object.values(tgs).filter(
      (tg: {Properties?: {Port?: number; TargetType?: string}}) =>
        tg.Properties?.Port === 5984 && tg.Properties?.TargetType === 'instance'
    );
    expect(couchInstanceTg).toHaveLength(0);
  });

  it('runs proxy Fargate task with hardened ACL env and Secrets Manager admin', () => {
    template.hasResourceProperties('AWS::ECS::TaskDefinition', {
      ContainerDefinitions: Match.arrayWith([
        Match.objectLike({
          Image: 'ghcr.io/peterbaker0/couch-auth-proxy:2.1.0',
          Environment: Match.arrayWith([
            {
              Name: 'COUCH_URL',
              Value: 'http://couchdb.internal.example.com:5984',
            },
            {Name: 'ACL_DB_INCLUDE', Value: '/^data-/'},
            {
              Name: 'ACL_ROUTE_INCLUDE',
              Value: 'pouch-sync,session,root',
            },
            {Name: 'ACL_AUTO_INSTALL', Value: 'true'},
            {Name: 'ACL_REQUIRE_CREATOR', Value: 'true'},
            {Name: 'ACL_FIELD_ID_CREATOR', Value: 'created_by'},
            {Name: 'ACL_FIELD_ID_INHERIT', Value: 'record_id'},
            {Name: 'COUCH_PRELOAD_DB_INCLUDE', Value: '/^data-/'},
            {
              Name: 'AUTH_RESOLVE_VIA_COUCH_SESSION',
              Value: 'true',
            },
            {
              Name: 'CORS_ORIGINS',
              Value: 'https://faims.example.com,https://web.example.com',
            },
          ]),
          Secrets: Match.arrayWith([
            Match.objectLike({Name: 'COUCH_ADMIN_USER'}),
            Match.objectLike({Name: 'COUCH_ADMIN_PASSWORD'}),
          ]),
        }),
      ]),
    });
  });

  it('sets Conductor PUBLIC vs INTERNAL Couch URLs, internal proxy URL, and proxy enabled', () => {
    const byName = conductorEnv(template);
    expect(byName.COUCHDB_PUBLIC_URL).toBe('https://couch.example.com:443');
    expect(byName.COUCHDB_INTERNAL_URL).toBe(
      'http://couchdb.internal.example.com:5984'
    );
    expect(byName.COUCH_AUTH_PROXY_ENABLED).toBe('true');
    expect(byName.COUCH_AUTH_PROXY_INTERNAL_URL).toBe(
      'http://couch-auth-proxy.proxy.internal.example.com:8000'
    );
  });

  it('registers Cloud Map private DNS and allows Conductor → proxy ingress on :8000', () => {
    template.hasResourceProperties(
      'AWS::ServiceDiscovery::PrivateDnsNamespace',
      {
        Name: 'proxy.internal.example.com',
      }
    );
    template.hasResourceProperties('AWS::ServiceDiscovery::Service', {
      Name: 'couch-auth-proxy',
      DnsConfig: Match.objectLike({
        DnsRecords: Match.arrayWith([Match.objectLike({Type: 'A', TTL: 10})]),
      }),
    });
    template.hasResourceProperties('AWS::ECS::Service', {
      ServiceRegistries: Match.arrayWith([
        Match.objectLike({RegistryArn: Match.anyValue()}),
      ]),
    });
    template.hasResourceProperties('AWS::EC2::SecurityGroupIngress', {
      IpProtocol: 'tcp',
      FromPort: 8000,
      ToPort: 8000,
      Description: 'Allow traffic from Conductor tasks to couch-auth-proxy',
    });
  });

  it('orders Conductor ECS service after couch-auth-proxy service stabilizes', () => {
    const services = template.findResources('AWS::ECS::Service');
    const entries = Object.entries(services) as Array<
      [string, {DependsOn?: string | string[]}]
    >;
    const proxyEntry = entries.find(([logicalId]) =>
      logicalId.includes('couchauthproxyservice')
    );
    const conductorEntry = entries.find(([logicalId]) =>
      logicalId.includes('conductorservice')
    );

    expect(proxyEntry).toBeDefined();
    expect(conductorEntry).toBeDefined();

    const rawDeps = conductorEntry![1].DependsOn;
    const deps = Array.isArray(rawDeps) ? rawDeps : rawDeps ? [rawDeps] : [];
    expect(deps).toContain(proxyEntry![0]);
  });

  it('wires ALB → proxy :8000 and proxy → Couch :5984 SGs while removing ALB → Couch :5984', () => {
    template.hasResourceProperties('AWS::EC2::SecurityGroupIngress', {
      IpProtocol: 'tcp',
      FromPort: 8000,
      ToPort: 8000,
      Description: 'Allow traffic from ALB to couch-auth-proxy',
    });
    template.hasResourceProperties('AWS::EC2::SecurityGroupIngress', {
      IpProtocol: 'tcp',
      FromPort: 5984,
      ToPort: 5984,
      Description: 'Allow couch-auth-proxy to CouchDB',
    });
    template.hasResourceProperties('AWS::EC2::SecurityGroupIngress', {
      IpProtocol: 'tcp',
      FromPort: 5984,
      ToPort: 5984,
      Description: 'Allow traffic from Conductor tasks to CouchDB',
    });

    const ingress = template.findResources('AWS::EC2::SecurityGroupIngress');
    const albToCouch = Object.values(ingress).filter(
      (r: {Properties?: {Description?: string}}) =>
        r.Properties?.Description ===
        'Allow traffic from ALB to CouchDB instances'
    );
    expect(albToCouch).toHaveLength(0);
  });
});

describe('couch-auth-proxy CDK wiring (disabled)', () => {
  const template = wireMinimalStack({proxyEnabled: false});

  it('registers ALB → Couch instance TG on :5984 and does not deploy proxy', () => {
    const tgs = template.findResources(
      'AWS::ElasticLoadBalancingV2::TargetGroup'
    );
    const couchInstanceTg = Object.values(tgs).filter(
      (tg: {Properties?: {Port?: number; TargetType?: string}}) =>
        tg.Properties?.Port === 5984 && tg.Properties?.TargetType === 'instance'
    );
    expect(couchInstanceTg.length).toBeGreaterThanOrEqual(1);

    const proxyTg = Object.values(tgs).filter(
      (tg: {Properties?: {HealthCheckPath?: string}}) =>
        tg.Properties?.HealthCheckPath === '/_couch-auth-proxy/health'
    );
    expect(proxyTg).toHaveLength(0);

    const tasks = template.findResources('AWS::ECS::TaskDefinition');
    const proxyTask = Object.values(tasks).find(
      (td: {
        Properties?: {
          ContainerDefinitions?: Array<{Image?: string}>;
        };
      }) =>
        td.Properties?.ContainerDefinitions?.some(c =>
          c.Image?.includes('couch-auth-proxy')
        )
    );
    expect(proxyTask).toBeUndefined();
    template.resourceCountIs('AWS::ServiceDiscovery::PrivateDnsNamespace', 0);
  });

  it('sets Conductor PUBLIC to couch hostname, proxy disabled, and omits internal proxy URL', () => {
    const byName = conductorEnv(template);
    expect(byName.COUCHDB_PUBLIC_URL).toBe('https://couch.example.com:443');
    expect(byName.COUCH_AUTH_PROXY_ENABLED).toBe('false');
    expect(byName.COUCH_AUTH_PROXY_INTERNAL_URL).toBeUndefined();
    // INTERNAL stays VPC DNS HTTP even when proxy is off
    expect(byName.COUCHDB_INTERNAL_URL).toBe(
      'http://couchdb.internal.example.com:5984'
    );
  });

  it('wires ALB → Couch :5984 SG and omits proxy SG ingress rules', () => {
    template.hasResourceProperties('AWS::EC2::SecurityGroupIngress', {
      IpProtocol: 'tcp',
      FromPort: 5984,
      ToPort: 5984,
      Description: 'Allow traffic from ALB to CouchDB instances',
    });

    const ingress = template.findResources('AWS::EC2::SecurityGroupIngress');
    const proxyRules = Object.values(ingress).filter(
      (r: {Properties?: {Description?: string}}) =>
        r.Properties?.Description ===
          'Allow traffic from ALB to couch-auth-proxy' ||
        r.Properties?.Description === 'Allow couch-auth-proxy to CouchDB'
    );
    expect(proxyRules).toHaveLength(0);
  });
});

describe.each([{proxyEnabled: true}, {proxyEnabled: false}])(
  'Conductor waits for in-VPC Couch access (proxyEnabled: $proxyEnabled)',
  options => {
    const template = wireMinimalStack(options);
    const [, service] = Object.entries(
      template.findResources('AWS::ECS::Service')
    ).find(([logicalId]) => logicalId.includes('conductorservice'))!;

    it('depends on the private Couch DNS record', () => {
      const [recordId] = Object.keys(
        template.findResources('AWS::Route53::RecordSet', {
          Properties: {Name: 'couchdb.internal.example.com.'},
        })
      );
      expect(recordId).toBeDefined();
      expect(service.DependsOn).toContain(recordId);
    });

    it('depends on the Conductor → Couch :5984 ingress rule', () => {
      const [ruleId] = Object.keys(
        template.findResources('AWS::EC2::SecurityGroupIngress', {
          Properties: {
            FromPort: 5984,
            Description: 'Allow traffic from Conductor tasks to CouchDB',
          },
        })
      );
      expect(ruleId).toBeDefined();
      expect(service.DependsOn).toContain(ruleId);
    });
  }
);
