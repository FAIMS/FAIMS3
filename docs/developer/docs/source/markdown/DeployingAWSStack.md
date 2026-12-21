# Deploying AWS Stack from scratch

This guide will explain how to go from an empty AWS account with some basic pre-requisites met, to a complete working FAIMS3 deployment.

Please keep a digital note taking app handy so you can reference some AWS resource IDs (ARNs) as we create some manual resources.

From now on, when I refer to commands in the CLI, assume unless otherwise stated they are running from `infrastructure/aws-cdk` as this is the working directory for the CDK project.

## External pre-requisites

### SMTP

You will need an SMTP server - including the following parameters:

```json
    "emailFromAddress": "notifications@your-domain.com",
    "emailFromName": "FAIMS Notification Service",
    "emailReplyTo": "support@your-domain.com",
    "testEmailAddress": "admin@your-domain.com",
```

And your credentials for it (which will be in AWS secrets manager) including the

- host URL
- port
- TLS true/false
- username
- password

SMTP2Go and Mailgun have been tested as functioning.

### Maptiler API

If you want to enable offline mapping, you will need to pay for a basic Maptiler API key.

## Installation

Follow the usual repository pre-requisites, i.e. ensure

- docker is installed
- nvm is being used to manage a node v20+

## Repo setup

**From the repo root**, install dependencies as per usual i.e.

```sh
pnpm i
```

## AWS Pre-requisites

You will need an IAM account with high level permissions (suggest `AdministratorAccess`) to carry out the deployment. You will need to have the `aws` command line tools [installed for your platform](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html)
and be authenticated in the current terminal session (`aws configure`).

## CDK Bootstrap

Follow the guide at [CDK Bootstrap](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-env.html) to bootstrap your AWS account with CDK.

Bootstrap can't be run from within the `aws-cdk` directory because it will be confused by the presence of `cdk.json`. Two options are to install
`aws-cdk` globally and run bootstrap from another directory:

```sh
pnpm i aws-cdk -g
cdk bootstrap aws://123456789012/ap-southeast-2
```

Or, use the installed copy of `aws-cdk` from the parent folder:

```sh
./aws-cdk/node_modules/.bin/cdk bootstrap aws://123456789012/ap-southeast-2
```

Replacing the AWS account ID above with your actual account. This should result in a stack being deployed successfully. If not, please consult the guide/online advice on any issues encountered.

## Domain name and certificates

The FAIMS stack will be deployed to a given base domain, with a wildcard set of subdomains. For this reason you will need the following

- a route 53 managed domain name (i.e. a route53 hosted zone of which CDK can programmatically add routes - the domain itself may not need to be purchased via Amazon's registry, but it needs to be delegated to a Route53 hosted zone)
- target region certificates for the **base domain and subdomains** - for example if you wish to deploy to `my-faims.com` you will need `my-faims.com` and `*.my-faims.com` in **both the target deployment region, and us-east-1**. You always need `us-east-1` because Cloudfront always uses US certs.

Setting up your domain names, and route 53 hosted zone is an issue that is quite specific to your context. However, I would recommend you have an entire hosted zone dedicated to this application if possible, so that CDK can fully manage it.

### Creating certificates

Navigate to AWS Certificate manager - **ensure you are in the target app deployment region**.

![aws certificate manager](assets/aws_cm.png)

Then select request certificate on the left panel, request a public certificate.

Enter the following settings. In (1) include your base domain e.g. test.com. In (2), include the wildcard subdomains i.e. '\*.test.com'.

![aws certificate manager](assets/cert.png)

Then add some tags if you like, and submit the cert.

Once submitted, click the "Create records in Route 53 button" - ensuring you have a managed hosted zone with control over the target domain.

**Note down the ARN of the certificate**. You can find it/copy it as below:

![aws certificate manager](assets/cert_arn.png)

Repeat this process, but using the `us-east-1` region, and note down the certificate ARN separately.

You should now have two validated certificates, and a target domain name noted down.

## Creating your configuration repository

The CDK deployment refers to a remote repository to manage configuration files. Configuration files are extensively documented in the `README` of the `infrastructure/aws-cdk` folder in the source code.

In short, create a private repository, and create the following files/structure within it

```text
.
├── configs
│   └── dev
│       ├── core.json
│       ├── aws.json
│       └── secrets.enc.json (optional)
└── README.md
```

Replacing `dev` with your proposed stage. There can be multiple stages, as in this example. I am going to deploy the `prod` stage.

```text
.
├── configs
│   ├── dev
│   │   ├── core.json
│   │   ├── aws.json
│   │   └── secrets.enc.json (optional)
│   └── prod
│       ├── core.json
│       ├── aws.json
│       └── secrets.enc.json (optional)
└── README.md
```

This is the one config layout for every platform. The deployment config is
**two files**: `core.json` (shared, non-secret — the same file every
platform uses, see [Build Configuration](Build-Configuration.md)) and
`aws.json` (AWS-only: stack/Fargate/domains plus Secrets Manager **ARNs,
never secret values** — Secrets Manager delivers values to the ECS task
and API at runtime, so no secret merging or decryption happens on the CDK
path; the optional SOPS `secrets.enc.json` is for non-AWS consumers and is
ignored by the CDK). Use `infrastructure/aws-cdk/configs/sample/core.json`
and `configs/sample/aws.json` as starting points. Legacy flat configs can
be converted with `library/build-config/scripts/migrate-aws-config.ts`.

From now on, when I refer to updating values in the config, edit
`core.json` / `aws.json` as appropriate (shared settings live in `core`,
AWS settings in `aws`). **Ensure you sync your changes using the shared
config sync script (`scripts/sync-deployment-config.sh`, run from the
FAIMS3 repo root) to pull/push the latest changes to your deployment
context as you go!** It mirrors each environment between the config repo
(`configs/<stage>/`) and a local working copy at `config/<stage>/` in the
FAIMS3 repo.

Validate that you can pull the config by running (from the FAIMS3 repo root)

```sh
./scripts/sync-deployment-config.sh pull prod --config-repo git@github.com:repo-org/repo-name.git
```

assuming you use SSH for git authentication. `prod` being replaced with your stage.

Now, when we edit the config, just change `config/<stage>/core.json` /
`config/<stage>/aws.json` in the local mirror, and push the changes using

```sh
./scripts/sync-deployment-config.sh push prod
```

## Completing your configuration

Now update the following values in your config files (`aws.json` unless
noted as `core`)

### Stack name

Set this to a nice short ID for the whole deployment. Changing this will require re-deploying the entire app! So choose something reasonable. It is just an identifier, it does not effect the app and is not displayed anywhere.

```json
  "stackName": "YourStackName",
```

### Hosted zone

Enter the domain and ID of the hosted zone, as above

```json
  "hostedZone": {
    "id": "your-hosted-zone-id",
    "name": "your-domain.com"
  },
```

You can find these in the hosted zones menu as below:

![hz details](assets/hz.png)

### Certs

Fill in these certificates - you noted down the ARNs earlier. Primary = your deployment region. Cloudfront = `us-east-1`

```json
  "certificates": {
    "primary": "arn:aws:acm:region:account-id:certificate/certificate-id",
    "cloudfront": "arn:aws:acm:us-east-1:account-id:certificate/certificate-id"
  },
```

### AWS Region and account ID

To be sure we are deploying to the right target, we include the AWS account ID and region:

```json
  "account": "your-aws-account-id",
  "region": "ap-southeast-2",
```

### Private and public key secrets

Next, we will generate and link to the JWT public and private key secrets.

To generate them, ensure your AWS credentials in the terminal are active for the target account.

Then run

```sh
./scripts/genKeysAWS.sh <stage name e.g. prod>
```

for example

```sh
./scripts/genKeysAWS.sh prod
```

This will generate the keys locally, and upload them to AWS SM. Grab the indicated ARNs in the output to the terminal, and put them in the JSON:

```json
  "secrets": {
    "privateKey": "arn:aws:secretsmanager:region:account-id:secret:signing-keys-secret-id"
  },
```

The public key lives in the same secret JSON (`rsa_public_key`); do not add a separate `publicKey` ARN.

### Branding, notebooks, maps, and support (`core.json`)

Shared UI and contact settings now live in `core.json` groups. Copy
`infrastructure/aws-cdk/configs/sample/core.json` and see
[Build Configuration](Build-Configuration.md) for every field. A typical
starting point:

```json
{
  "branding": {
    "theme": "default",
    "defaults": {
      "longTitle": "FAIMS Mobile",
      "shortTitle": "FAIMS"
    },
    "web": {
      "documentTitle": "Control Centre",
      "logoSubtitle": "Control Centre"
    }
  },
  "notebookAndRecordUX": {
    "notebookListType": "tabs",
    "notebookName": "notebook"
  },
  "android": {
    "appId": "FAIMS"
  },
  "maps": {
    "mapSource": "maptiler",
    "mapSourceKey": "your-maptiler-api-key",
    "satelliteSource": "esri",
    "offlineMaps": true,
    "mapStyle": "basic"
  },
  "support": {
    "supportEmail": "support@your-domain.com",
    "privacyPolicyUrl": "https://your-domain.com/privacy-policy",
    "appContactUrl": "https://your-domain.com/contact"
  }
}
```

- `branding.theme`: `default`, `fieldmark`, or `bssTheme` (`bubble` is retired).
- `notebookAndRecordUX.notebookListType`: `tabs` or `headings`.
- `notebookAndRecordUX.notebookName`: display name for notebooks, e.g. `survey`.
- `android.appId`: registered ID for associated mobile apps.
- `maps`: tile provider, API key, optional satellite source, and offline downloads (OSM cannot enable offline maps).
- `support`: contact email, privacy policy, and contact URL.

If you just want to get a deployment going, you can leave most of these options default.

### Couch DB Detailed instance configuration

The following parameters configure couch DB. Most are related to the instance size or monitoring thresholds. For more documentation on what they mean - see the configuration section of the infrastructure README.

I recommend the following configuration for a production level deployment - you may want to tinker with the volume size, and you'll need to update your contact email. If you are getting too many threshold emails, consider whether you need to increase resources, or increase the threshold.

```json
  "couch": {
    "volumeSize": 150,
    "instanceType": "m5.large",
    "monitoring": {
      "cpu": {
        "threshold": 80,
        "evaluationPeriods": 3,
        "datapointsToAlarm": 2
      },
      "memory": {
        "threshold": 85,
        "evaluationPeriods": 3,
        "datapointsToAlarm": 2
      },
      "disk": {
        "threshold": 70,
        "evaluationPeriods": 3,
        "datapointsToAlarm": 2
      },
      "statusCheck": {
        "evaluationPeriods": 2,
        "datapointsToAlarm": 2
      },
      "networkIn": {
        "threshold": 10000000,
        "evaluationPeriods": 3,
        "datapointsToAlarm": 2
      },
      "networkOut": {
        "threshold": 50000000,
        "evaluationPeriods": 5,
        "datapointsToAlarm": 3
      },
      "http5xx": {
        "threshold": 10,
        "evaluationPeriods": 5,
        "datapointsToAlarm": 3
      },
      "alarmTopic": {
        "emailAddress": "TODO@gmail.com"
      }
    }
  }
```

### Backups

```json
  "backup": {
    "vaultName": "faims-backup-vault",
    "retentionDays": 30,
    "scheduleExpression": "cron(0 3 * * ? *)"
  },
```

The prior configuration is valid - consider the combination of retention and schedule which suits your requirements for snapshot retention.

These snapshots retain the **EBS Volume backing couch** - we have tested that you can recover completely from this volume. Recovery procedure (draft): [CouchDB backup recovery on AWS](./CouchBackupRecoveryGuideAWS.md).

The above expression schedules a daily update at 3am - in combination with 30 day retentions, this means 30 concurrent snapshots - if you have a lot of data, this could result in a lot of storage costs - so beware.

**Note** The backup vault you create here will not be deleted in the case of a failed
deployment. This will then result in future deployments failing because there is
already a backup vault with this name. You can remove the backup vault [from the AWS console](https://docs.aws.amazon.com/aws-backup/latest/devguide/create-a-vault.html#delete-a-vault) or, if there are no existing backup snapshots, with the command:

```sh
aws backup delete-backup-vault \
  --backup-vault-name faims-backup-vault \
  --region ap-southeast-2
```

### Conductor (API) Configuration

Conductor configuration is split between **`core.json`** (the persistent server id `identity.serverId`, the JWT issuer `auth.jwtIss`, shared instance branding, and startup-migration flags) and **`aws.json`** (Fargate image/sizing, autoscaling, `localhostWhitelist`, and `enhancedObservability`). `serverId` is a persistent URL- and storage-safe slug using lowercase ASCII letters, digits, and single hyphens (for example `my-field-server`). `jwtIss` is an https URL. `branding.api.serverName` and `serverDescription` are the display strings on `GET /api/info`.

In **`core.json`**:

```json
  "identity": {
    "serverId": "faims-server"
  },
  "auth": {
    "jwtIss": "https://api.example.com"
  },
  "branding": {
    "api": {
      "serverName": "FAIMS Server",
      "serverDescription": "FAIMS Conductor instance deployment.",
      "inviteCodePrefix": "FAIMS"
    }
  },
  "migration": {
    "disableMigrateOnStartup": false,
    "startupMigrationLockEnabled": true,
    "startupMigrationLockTimeoutMs": 1800000
  },
```

In **`aws.json`**:

```json
  "conductor": {
    "conductorDockerImage": "see-below",
    "conductorDockerImageTag": "latest",
    "cpu": 1024,
    "memory": 2048,
    "autoScaling": {
      "minCapacity": 1,
      "maxCapacity": 10,
      "targetCpuUtilization": 70,
      "targetMemoryUtilization": 70,
      "scaleInCooldown": 300,
      "scaleOutCooldown": 60
    },
    "localhostWhitelist": false,
    "enhancedObservability": true
  },
```

`autoScaling.desiredCapacity` is optional and should usually be omitted. When set, every service update writes that value as ECS `DesiredCount` and resets the live autoscaled count. Omit it so CloudFormation uses 1 on create and keeps the current count on update; `minCapacity` is the floor.

`core.migration.disableMigrateOnStartup` is optional (default `false`). When `true`, CDK sets `DISABLE_MIGRATE_ON_STARTUP=true` and API boot skips Couch migrate and notebook walks — use only when migrate is handled out of band (`pnpm migrate-with-keys`) or for a debug stack against an already-migrated DB. The lock is then unused: omit `startupMigrationLockEnabled` or set it `false`. Setting `startupMigrationLockEnabled: true` together with `disableMigrateOnStartup: true` fails config validation (nothing to lock).

AWS ECS is a cluster: when migrate-on-startup is still on, CDK **defaults the Couch-mediated startup-migration lock on** (`STARTUP_MIGRATION_LOCK_ENABLED=true`) when `core.migration.startupMigrationLockEnabled` is omitted or `true`, so replicas claim/wait instead of racing `initialiseAndMigrateDBs`. Set `startupMigrationLockEnabled: false` only for a single-task / debug stack — the same reason local `pnpm run dev` defaults the env flag **off** (a killed reload can leave a `running` lock that strands the next boot until the steal timeout). Clustered production deployments **must leave the lock enabled** if they still migrate on boot.

`core.migration.startupMigrationLockTimeoutMs` is optional (default 1800000 / 30 minutes). It is passed through as `STARTUP_MIGRATION_LOCK_TIMEOUT_MS`. Clustered waiters poll until the lock is `complete` or `failed`; if it is still `running` after this age (`now - startedAtMs`, no heartbeat) they steal the lock and run migrate themselves — they do not skip migrate and attach. A steal does not cancel the original doer, so a slow-but-alive holder can overlap with the thief. Only used when the lock is enabled.

Conductor binds liveness `GET /up` (200, no Couch) before startup migrations, then attaches the rest of the API on the same listener. Old Conductor images already served `/up`, so the ALB target group can probe `/up` across the image cutover. `GET /ready` is mounted only after the full API attaches. ECS `healthCheckGracePeriod` is 120s to cover Node import through that first bind — not the migrate itself.

You need to update the following

- `conductorDockerImage`: you can either use `ghcr.io/faims/faims3-api` OR you
  can fork the repo, and deploy your own container to GHCR, which will allow you
  more control over the lifecycle. I think by default use a tagged version of the
  FAIMS upstream container image.
  If you fork the repository, the image name will be `ghcr.io/org/reponame-api`
  where `org` will be the organisation owning
  your repository, `reponame` is the lowercase version of the repository name.  
  You should see the package listed in your repository packages list.

- `conductorDockerImageTag`: I don't recommend using latest, as you may get out
  of sync, instead, specify the specific commit e.g. `sha-522bb4b`

The remaining options are for your consideration. They are largely performance, the below is a suitable production profile:

```json
        "cpu": 2048,
        "memory": 4096,
        "autoScaling": {
            "minCapacity": 2,
            "maxCapacity": 5,
            "targetCpuUtilization": 60,
            "targetMemoryUtilization": 65,
            "scaleInCooldown": 600,
            "scaleOutCooldown": 120
        }
```

keep `localhostWhitelist` false unless you are deploying a DEV server - this determines whether `localhost` is a valid URL for auth redirects. This is insecure for production systems.

### Domains

All of the routes used in the app are controlled by these domain prefixes - they will be subdomains on the specified base domain. E.g. for `your-domain.com`, this would result in couch being at `couchdb.your-domain.com`. Choose accordingly.

```json
  "domains": {
    "baseDomain": "your-domain.com",
    "conductor": "conductor",
    "couch": "couchdb",
    "faims": "faims",
    "web": "web"
  },
```

I am using the following prefixes:

```json
  "domains": {
    "conductor": "api",
    "couch": "db",
    "faims": "app",
    "web": "manager"
  },
```

Note that:

- conductor = the API
- couch = the main DB
- faims = the web deployment of the collection app
- web = the control center/admin console

### Mobile application links

Put in the public links to the iOS and Android apps in **`core.json`** under `endpoints`, once they are deployed. I would recommend deploying the backend and web interfaces first (what we are doing now), then adding in the app deployments.

```json
  "endpoints": {
    "androidAppPublicUrl": "https://play.google.com/store/apps/details?id=your.android.app.id",
    "iosAppPublicUrl": "https://apps.apple.com/app/your-ios-app-id"
  },
```

### Authentication Configuration

By default only local authentication (email and password) is supported, but additional
identity providers can be configured. Currently supported providers are Google, any
OIDC compliant provider, and SAML 2.0 identity providers.

Provider **definitions** live in **`core.json`** (`core.authProviders`), while the enabled provider IDs and the Secrets Manager ARN holding their credentials live in **`aws.json`** (`aws.authProviders`).

In **`core.json`**:

```json
  "authProviders": {
    "google": {
      "id": "google",
      "type": "google",
      "index": 1,
      "displayName": "Google",
      "helperText": "Login with Google",
      "scope": ["profile", "email", "https://www.googleapis.com/auth/plus.login"]
    },
    "someOidcProvider": {
      "id": "someOidcProvider",
      "type": "oidc",
      "index": 2,
      "displayName": "OIDC Provider",
      "helperText": "Log in with your organization's OIDC provider.",
      "issuer": "https://your-oidc-provider.com",
      "authorizationURL": "https://your-oidc-provider.com/authorize",
      "tokenURL": "https://your-oidc-provider.com/token",
      "userInfoURL": "https://your-oidc-provider.com/userinfo",
      "scope": ["openid", "profile", "email"]
    }
  },
```

In **`aws.json`**:

```json
  "authProviders": {
    "providers": ["google", "someOidcProvider"],
    "secretArn": "arn:aws:secretsmanager:region:account-id:secret:auth-providers-credentials-id"
  },
```

The `aws.authProviders.providers` array lists the provider IDs enabled for this stack; for each ID there must be a matching entry in `core.authProviders`.

The `aws.authProviders.secretArn` property contains the ARN of an AWS Secrets Manager secret containing the credentials for each enabled provider (see [Creating Secrets](#creating-secrets)).

For **Google** and **OIDC** providers, include in the Secrets Manager secret JSON:

```json
{
  "provider-clientID": "your-client-id",
  "provider-clientSecret": "your-client-secret"
}
```

where `provider` matches the provider ID in `core.authProviders`.

Each entry in `core.authProviders` contains the non-secret configuration for that provider (`id`, `type`, `displayName`, optional `index`, `helperText`, and `scope` array). We currently support `google`, `oidc`, and `saml`.
There should only be one entry of type `google`. The optional `index` property defines where this
appears in the list of providers. The `displayName` property will be used to title the
login button (`Continue with XXX`). The optional `helperText` property is a string that
will be displayed below the login button.

There can be more than one OIDC provider. In addition to the common properties there are four
properties that configure the OIDC endpoint: `issuer`, `authorizationURL`, `tokenURL`, and `userInfoURL`.

#### SAML Authentication

SAML 2.0 providers require more detailed configuration. The configuration is based on the
[passport-saml](https://www.passportjs.org/packages/passport-saml/) specification, with full
schema documentation available in `SAMLAuthProviderConfigSchema` in `@faims3/build-config`.

**Example SAML configuration:**

In **`core.json`**:

```json
  "authProviders": {
    "enterprise-sso": {
      "id": "enterprise-sso",
      "type": "saml",
      "index": 1,
      "displayName": "Enterprise SSO",
      "helperText": "Log in with your organization account",
      "scope": ["profile", "email"],
      "entryPoint": "https://idp.example.com/sso/saml",
      "issuer": "https://your-app.example.com",
      "idpPublicKey": "-----BEGIN CERTIFICATE-----\nMIIC...\n-----END CERTIFICATE-----",
      "identifierFormat": "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
      "wantAssertionsSigned": true,
      "signatureAlgorithm": "sha256"
    }
  }
```

In **`aws.json`**:

```json
  "authProviders": {
    "providers": ["enterprise-sso"],
    "secretArn": "arn:aws:secretsmanager:region:account-id:secret:auth-providers-credentials-id"
  }
```

**Required SAML fields:**

| Field        | Description                                                        |
| ------------ | ------------------------------------------------------------------ |
| `entryPoint` | The IdP's SSO URL where authentication requests are sent           |
| `issuer`     | Your Service Provider entity ID (typically your application's URL) |

**Recommended SAML fields:**

| Field                  | Description                                                                                                                                                     |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `idpPublicKey`         | The IdP's public certificate for verifying signatures (PEM format). Can be placed in config or secrets.                                                         |
| `identifierFormat`     | The NameID format to request. Common values: `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress` or `urn:oasis:names:tc:SAML:2.0:nameid-format:persistent` |
| `wantAssertionsSigned` | Set to `true` to require signed assertions (recommended for security)                                                                                           |
| `signatureAlgorithm`   | Algorithm for signing requests: `sha1`, `sha256`, or `sha512` (default: `sha256`)                                                                               |

**Optional SAML fields:**

| Field                          | Description                                                                                                                                     |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `signMetadata`                 | Sign the metadata endpoint document using the provided privateKey? 'true' or 'false'. Default false.                                            |
| `callbackURL`                  | Full callback URL for SAML responses. If not specified, the system generates one automatically.                                                 |
| `callbackMethods`              | HTTP methods for the ACS callback route: `GET`, `POST`, or both as `["GET","POST"]` in JSON (CDK) / comma-separated env (default in CDK: POST). |
| `authnRequestBinding`          | Outbound sign-in request: `HTTP-Redirect` (default, 302 + query) or `HTTP-POST` (auto-submit form to IdP; passport-saml `authnRequestBinding`). |
| `metadataErrorURL`             | Optional absolute URL for SPSSODescriptor `errorURL` in SAML metadata (default: Conductor `/auth/{provider}/sso-error`).                        |
| `ssoErrorPageReturnURL`        | Primary button URL on the per-provider SSO error page (default: web app public URL).                                                            |
| `disableRequestedAuthnContext` | Set to `true` for ADFS compatibility                                                                                                            |
| `forceAuthn`                   | Set to `true` to force re-authentication even with a valid IdP session                                                                          |
| `acceptedClockSkewMs`          | Allowed clock drift in milliseconds between SP and IdP (default: `0`, use `-1` to disable)                                                      |
| `logoutURL`                    | IdP's logout URL for single logout support                                                                                                      |
| `audience`                     | Expected audience value in SAML responses (for additional validation)                                                                           |
| `idpIssuer`                    | Expected issuer value from IdP (for logout validation)                                                                                          |

**SAML secrets:**

For SAML providers, the secret should contain your Service Provider's keypair for signing
requests and decrypting assertions:

```json
{
  "provider-privateKey": "-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----",
  "provider-publicKey": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----",
  "provider-idpPublicKey": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----"
}
```

| Secret Key              | Description                                                                       |
| ----------------------- | --------------------------------------------------------------------------------- |
| `provider-privateKey`   | Your SP's private key for signing requests and decrypting assertions (PEM format) |
| `provider-publicKey`    | Your SP's public certificate, included in metadata for the IdP (PEM format)       |
| `provider-idpPublicKey` | The IdP's public certificate. Required in SM when omitted from `core.json`.       |

**Note:** The `idpPublicKey` can be specified either in `core.authProviders` (as shown
in the example) or in Secrets Manager as `provider-idpPublicKey`. The CDK wires the
SM key only when the core value is omitted, so a secrets-only cert still reaches
Conductor. If both are set, the core value is used.

**SP Metadata:**

Once configured, your Service Provider metadata is available at:

```
https://your-conductor-url/auth/provider-name/metadata
```

Provide this URL to your Identity Provider administrator to configure the trust relationship.
The metadata includes your entity ID, callback URL, and public certificates for encryption and signing.

If you want to **sign this metadata using your private key** ensure you have a
`privateKey` set and include the `signMetadata` true configuration.

#### Validating SAML metadata

To ensure your metadata is signed appropriately you can use the below validation script.

First, install the xml cryptography package needed

```
sudo apt-get install xmlsec1
```

Then

```
# From FAIMS3 repo root
cd api
./scripts/validateSamlMetadata.sh <API_URL>/auth/<PROVIDER_NAME>/metadata
```

This will curl the metadata, and validate the signature.

### SMTP Configuration

As noted previously, you need to have an SMTP server configured to send email validations, password resets etc.

First, gather your connection details, then create an AWS Secret Manager secret
with the following content (see [Creating Secrets](#creating-secrets)).

```json
{
  "host": "host-url",
  "port": "2525",
  "secure": "false",
  "user": "email@email.com",
  "pass": "password"
}
```

Put the non-secret email identity in `core.email` and the credentials ARN
on `aws.smtpCredentialsSecretArn`:

```json
  "email": {
    "emailServiceType": "SMTP",
    "emailFromAddress": "notifications@your-domain.com",
    "emailFromName": "FAIMS Notification Service",
    "emailReplyTo": "support@your-domain.com",
    "testEmailAddress": "admin@your-domain.com",
    "smtpCacheExpirySeconds": 300
  }
```

```json
  "smtpCredentialsSecretArn": "arn:aws:secretsmanager:region:account-id:secret:smtp-credentials-id"
```

## Creating Secrets

To manage the secrets for authentication and SMTP configurations there is a script `genSecrets.sh`
which will create secrets in AWS Secrets Manager from a JSON configuration file.

First create a configuration file by copying `infrastructure/aws-cdk/configs/secrets-sample.json`

```json
{
  "auth": {
    "google-clientID": "your-google-client-id",
    "google-clientSecret": "your-google-client-secret",
    "someOidcProvider-clientID": "your-oidc-client-id",
    "someOidcProvider-clientSecret": "your-oidc-client-secret"
  },
  "smtp": {
    "host": "host-url",
    "port": "2525",
    "secure": "false",
    "user": "email@email.com",
    "pass": "password"
  }
}
```

The top level properties in this file will be the names of the secrets created. The values of each property will be the value of the secret.

Run the script:

```text
Usage: ./scripts/genSecrets.sh <secrets_file> <config_file> [--replace]
  <secrets_file>: Path to JSON file containing secrets (with 'auth' and 'smtp' keys)
  <config_file>: Path to deployment configuration JSON file
  [--replace]: Optional flag to replace existing secrets instead of aborting.
```

For example:

```sh
./scripts/genSecrets.sh configs/my-secrets.json ../../config/prod/aws.json
```

The script will show an error if the secrets already exist. In this case you can add the
`--replace` flag to have it replace them with new secrets.

The script will copy the resulting ARNs into the correct places in your
`aws.json`. (Only ARNs ever land in the config files — the CDK never reads
the secret values.)

## Deploying using your configuration

You have bootstrapped your CDK account, setup some initial dependencies, and configured your config (remembering to push it using `./scripts/sync-deployment-config.sh push <stage>` from the repo root), you should be ready to deploy FAIMS now.

To deploy, first ensure you have your AWS credentials for the target account configured.

Next, tell our CDK scripts which config to use, by setting the below environment variable to the name of your environment (loading the local mirror `config/prod/core.json` + `aws.json` at the repo root; or set `CONFIG_DIR` to an env folder in a checked-out config repo, as CI does)

```bash
export CONFIG_ENV=prod
```

then run a CDK diff

```sh
pnpm cdk diff
```

Note that this will take some time, as it involves building out some Docker and/or local assets.

Given that the application is not deployed yet, the diff should be successful, and indicate all new assets (green).

Once you're happy that the diff is as you expect, run a deploy!

```sh
pnpm cdk deploy
```

This will rebuild some assets, and request permission to deploy.

In my case, deployment was successful in about 10 minutes.

## Migrating your database

To get started, you'll need to run the DB migration.

Before doing this, you'll need to find the auto generated DB credentials. Navigate to AWS Secrets Manager, and find the secret with a name such as `couchdbCouchDBAdminPassword-ABCD1234`. Click on it, and retrieve the secret value.

**Warning**: This is the root credentials for the DB. Do NOT share this, or leave it in a vulnerable location.

Now, from the repo root, setup a `.env` file in the `api` package:

```sh
cd api
cp .env.dist .env
```

Then add the following values to the bottom of the .env file.

In-VPC Conductor / worker tasks use
`COUCHDB_INTERNAL_URL=http://couchdb.internal.<baseDomain>:5984`.
`api-env-from-cdk-stack.sh` copies that VPC hostname, which laptops cannot resolve.
When `aws.json` leaves `couchAuthProxy.enabled` at `false`, Couch is on the
public ALB so a laptop migrate can temporarily set `COUCHDB_INTERNAL_URL` to
`COUCHDB_PUBLIC_URL`. When `couchAuthProxy.enabled` is `true`, the public URL
is the proxy — migrate must reach internal Couch directly (SSM tunnel; see
[CouchDB backup recovery on AWS](./CouchBackupRecoveryGuideAWS.md) and
[Authorisation/CouchAuthProxyDeployment.md](./Authorisation/CouchAuthProxyDeployment.md)).

```sh
# OVERRIDES
COUCHDB_USER=admin
COUCHDB_PASSWORD="<YOUR DB PASSWORD>"
COUCHDB_EXTERNAL_PORT=443
# The CDK stack always sets these on Conductor:
#   PUBLIC   → https://<couch subdomain>.<domain>:443  (ALB → proxy when enabled, else Couch)
#   INTERNAL → http://couchdb.internal.<domain>:5984   (VPC private DNS, admin Basic)
# For local migrate against a deployed stack with couch-auth-proxy enabled,
# INTERNAL must reach Couch directly (SSM port-forward / VPN / ssh -L) — never
# the public proxy URL.
COUCHDB_INTERNAL_URL=http://couchdb.internal.<your domain>:5984
# Public sync URL advertised to the app as dataDb.base_url (proxy hostname when enabled).
COUCHDB_PUBLIC_URL=https://couch.<your domain>:443
AWS_DEFAULT_REGION=<your deployment region e.g. ap-southeast-2>
KEY_SOURCE=AWS_SM
AWS_SECRET_KEY_ARN=<secret ARN of the private key in AWS SM>
```

**Note**: The Secret key ARN above should be the same value as the

```json
  "secrets": {
    "privateKey": "arn:aws:secretsmanager:region:account-id:secret:private-key-secret-id",
```

value from above.

From within `api` (again ensuring your have AWS creds active!)

```sh
pnpm i
npx turbo build
pnpm run migrate --keys
```

This will migrate all the databases, and force push the JWT signing keys. In the future, you do not need to include the `-- --keys` postfix for routine migrations.

You should see output similar to

```text
Public keys will be configured during migration
AWS SM Key Cache miss
JWT public key configured in CouchDB
Database auth (AUTH) is already up to date at version 5
Database invites (INVITES) is already up to date at version 3
Database people (PEOPLE) is already up to date at version 4
Database projects (PROJECTS) is already up to date at version 2
Database templates (TEMPLATES) is already up to date at version 2
Migration completed successfully
```

After you have migrated your databases, the system should be fully operational.

## Bootstrapping your user account

I don't recommend using the CouchDB admin user/password to manage the system. Instead

1. create a team e.g. System Managers
2. create an admin team invite
3. open the invite link in a new anonymous tab and sign up with a real email/password
4. returning to your CouchDB admin account tab/window, refresh to see the new user (you), and grant them the General Admin role
5. logout of the CouchDB admin account, and sign in with your personal account

You can now manage the deployment with your personal login.

## couch-auth-proxy (per-document sync ACL)

Public Pouch↔Couch sync goes through couch-auth-proxy when
`couchAuthProxy.enabled` is **`true`** in `aws.json` (default **`false`** keeps
legacy ALB → Couch). Tune via `couchAuthProxy` in your `aws.json` (see
[infrastructure/aws-cdk/README.md](../../../../../infrastructure/aws-cdk/README.md)):

```json
"couchAuthProxy": {
  "enabled": true,
  "image": "ghcr.io/peterbaker0/couch-auth-proxy",
  "imageTag": "2.1.0",
  "cpu": 512,
  "memory": 1024,
  "desiredCount": 2
}
```

When enabled:

- public `couch.*` / `db.*` hostname on the shared ALB → **couch-auth-proxy** ECS
- Conductor `COUCH_AUTH_PROXY_ENABLED=true`, `COUCHDB_PUBLIC_URL` → that hostname;
  `COUCHDB_INTERNAL_URL` → `http://couchdb.internal.<baseDomain>:5984` (VPC private DNS)
- Couch `:5984` is **not** registered on the internet-facing ALB (SG: proxy + Conductor + spatial workers only)

When disabled: ALB → Couch; Conductor `COUCH_AUTH_PROXY_ENABLED=false` (no proxy
HTTP); `_design/faims_acl_shape` is still installed so the proxy can be enabled
later without migrating data documents.

**After enabling:** run `migrate-with-keys` (or let Conductor startup init roll
out `_design/faims_acl_shape` and warm/patch `dbacl`), then **check** ACL
overlays with `pnpm --filter=@faims3/api run repair-data-db-acl --check`. Use
`--write` only if check reports missing/mismatched overlays. No data-document
migration is needed because `couch-auth-proxy` v2.1+ reads `created_by` and
`record_id` directly.

Architecture / ownership:
[SyncAccessControl](Authorisation/SyncAccessControl.md).  
Design / CDK details: [infrastructure/aws-cdk/README.md](../../../../../infrastructure/aws-cdk/README.md).  
Deployment & operations guide: [CouchAuthProxyDeployment](Authorisation/CouchAuthProxyDeployment.md).

## GitHub Actions (validate + one-click CDK deploy)

The workflows in this repo already use the two-file config layout. You do not write env vars into the YAML — you create GitHub Environments and put the config-targeting settings on each one. Every workflow (CDK, validate, mobile) has a dropdown for `dev`, `prod`, or `stage`. Need more names? Fork and add another choice plus Environment.

### What to copy

If you are working from a fork, keep these files (or copy them from `.github/workflow-templates/`):

- `.github/actions/config/action.yml` — resolves `configs/<env>/` (`core.json` required; `aws.json` / `secrets.enc.json` optional) and outputs `CONFIG_DIR` plus AWS account/region when `aws.json` is present
- `.github/workflows/validate-config.yml` — checkout + parse `core.json` via `@faims3/build-config`; also parse `aws.json` (CDK) and a SOPS secrets overlay when those files are present. No AWS credentials
- `.github/workflows/deploy-aws-cdk.yml` — same checkout, then `cdk diff` / `cdk deploy`

### GitHub Environments and settings

Create GitHub Environments named `dev`, `prod`, and `stage`. Protect `prod` with required reviewers if you can. On **each** Environment set:

| Setting              | Type     | Purpose                                                                      |
| -------------------- | -------- | ---------------------------------------------------------------------------- |
| `GIT_AUTHORIZATION`  | Secret   | Token with read access to the private config repo                            |
| `CONFIG_REPO_SLUG`   | Variable | Config repo slug (`owner/repo`)                                              |
| `CONFIG_ENVIRONMENT` | Variable | Required. Config-repo folder this GitHub Environment maps to                 |
| `CONFIG_BRANCH`      | Variable | Optional; defaults to `main`                                                 |
| `CONFIG_REPO_PATH`   | Variable | Optional; defaults to `configs`                                              |
| `DEPLOY_GA_ROLE_ARN` | Variable | IAM role the deploy workflow assumes via OIDC. Not used by `validate-config` |

The config repo folder the workflows read is `<CONFIG_REPO_PATH>/<CONFIG_ENVIRONMENT>/`:

```text
<config-repo>/configs/prod/core.json
<config-repo>/configs/prod/aws.json          # optional; required for CDK deploy
<config-repo>/configs/prod/secrets.enc.json  # optional; validated when SOPS_AGE_KEY is set
```

Deploy also needs an AWS IAM role that trusts GitHub's OIDC provider (`permissions: id-token: write` is already in `deploy-aws-cdk.yml`). Validate does not.

### First check

Run **Validate FAIMS deployment config** from the Actions tab and pick `dev`, `prod`, or `stage`. That confirms the token can clone the config repo and that `core.json` parses. If `aws.json` is present it is checked with the same parser CDK uses; if `secrets.enc.json` is present and `SOPS_AGE_KEY` is set, the decrypted overlay is merged and parsed too. Then run **CDK Deploy FAIMS3 to AWS** with `diff` before `deploy`.

## Additional configurations

There are other additional configurations we did not cover, however they are out of scope for this particular tutorial.

For example, you can configure Google social sign in, and apply different theming.
