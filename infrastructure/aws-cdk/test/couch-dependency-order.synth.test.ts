/**
 * Synth-level assertions that backend ECS services wait for in-VPC Couch
 * access. Uses the real stack so removing the wiring there fails these tests.
 */
import path from 'path';
import * as cdk from 'aws-cdk-lib';
import {Template} from 'aws-cdk-lib/assertions';
import {loadConfigFiles} from '../lib/config';
import {FaimsInfraStack} from '../lib/faims-infra-stack';

// Building the front-end needs Docker and is unrelated to service ordering.
jest.mock('../lib/components/front-end', () => ({
  FaimsFrontEnd: class {},
}));

const SAMPLE_CONFIG_DIR = path.join(__dirname, '..', 'configs', 'sample');
const SECRET_ARN =
  'arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:test-AbCdEf';

/** The sample config has placeholder ARNs and a snapshot ID that CDK rejects. */
function loadSampleConfig() {
  const config = loadConfigFiles(
    path.join(SAMPLE_CONFIG_DIR, 'core.json'),
    path.join(SAMPLE_CONFIG_DIR, 'aws.json')
  );
  config.aws.couch.ebsRecoverySnapshotId = undefined;
  return JSON.parse(JSON.stringify(config), (_key, value) =>
    typeof value === 'string' && value.startsWith('arn:aws:secretsmanager:')
      ? SECRET_ARN
      : value
  ) as typeof config;
}

function synthStack(proxyEnabled: boolean): Template {
  const config = loadSampleConfig();
  config.aws.couchAuthProxy.enabled = proxyEnabled;
  const stack = new FaimsInfraStack(new cdk.App(), 'TestStack', {
    env: {account: '123456789012', region: 'ap-southeast-2'},
    config,
  });
  return Template.fromStack(stack);
}

describe.each([{proxyEnabled: true}, {proxyEnabled: false}])(
  'services wait for in-VPC Couch access (proxyEnabled: $proxyEnabled)',
  ({proxyEnabled}) => {
    let template: Template;
    beforeAll(() => {
      template = synthStack(proxyEnabled);
    });

    it.each([
      ['Conductor', 'conductorservice'],
      ['capacity manager', 'capacitymanagerservice'],
    ])('%s depends on the DNS record and ingress rule', (_name, idPart) => {
      const services = Object.entries(
        template.findResources('AWS::ECS::Service')
      ).filter(([logicalId]) => logicalId.includes(idPart));
      const recordIds = Object.keys(
        template.findResources('AWS::Route53::RecordSet')
      ).filter(logicalId => logicalId.includes('CouchInternalARecord'));
      const ruleIds = Object.keys(
        template.findResources('AWS::EC2::SecurityGroupIngress', {
          Properties: {
            FromPort: 5984,
            Description: 'Allow traffic from Conductor tasks to CouchDB',
          },
        })
      );

      expect(services).toHaveLength(1);
      expect(recordIds).toHaveLength(1);
      expect(ruleIds).toHaveLength(1);
      expect(services[0][1].DependsOn).toEqual(
        expect.arrayContaining([...recordIds, ...ruleIds])
      );
    });
  }
);
