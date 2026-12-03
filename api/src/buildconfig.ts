// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: buildconfig.ts
 * Description:
 *   Server configuration. Env-backed scalars and server-specific derivation
 *   (signing-key identity, Couch auth, token lifetimes, email/SMTP,
 *   map-layer attachment storage, and spatial worker capacity) are parsed by
 *   `@faims3/build-config` (`parseApiEnv`). This module layers on Node-only
 *   work: key-file existence and the key/email/attachment-storage service
 *   singletons.
 *   Prefer importing `{config}` and reading `config.<field>`.
 */

import {parseApiEnv, SHARED_DEFAULTS} from '@faims3/build-config';
import {slugify} from '@faims3/data-model';
import crypto from 'crypto';
import {existsSync, mkdirSync, writeFileSync} from 'fs';
import {
  AttachmentStorageType,
  createAttachmentStorageService,
  IAttachmentStorageService,
} from './services/attachmentStorageService';
import {CapacityProviderType} from './services/capacityProvider';
import {
  createEmailService,
  EmailServiceType,
  IEmailService,
} from './services/emailService';
import {getKeyService, IKeyService, KeySource} from './services/keyService';

import {version as packageVersion} from '../package.json';

console.log(`Using API version from package.json: ${packageVersion}`);

/** Fallback export-limiter window (10 min) if a caller needs the constant. */
export const DEFAULT_EXPORT_RATE_LIMITER_WINDOW_MS =
  SHARED_DEFAULTS.exportRateLimiterWindowMs;
/** Fallback export-limiter allowance if a caller needs the constant. */
export const DEFAULT_EXPORT_RATE_LIMITER_PER_WINDOW =
  SHARED_DEFAULTS.exportRateLimiterPerWindow;
/** Fallback feedback-limiter window (10 min) if a caller needs the constant. */
export const DEFAULT_FEEDBACK_RATE_LIMITER_WINDOW_MS =
  SHARED_DEFAULTS.feedbackRateLimiterWindowMs;
/** Fallback feedback-limiter allowance if a caller needs the constant. */
export const DEFAULT_FEEDBACK_RATE_LIMITER_PER_WINDOW =
  SHARED_DEFAULTS.feedbackRateLimiterPerWindow;

const parsed = parseApiEnv(process.env);

const keyFilePath = existsSync(parsed.keyFilePath) ? parsed.keyFilePath : '.';

/**
 * The singleton configuration object. Prefer reading values from here.
 *
 * Note: intentionally not frozen so that tests can override individual values
 * at runtime (e.g. provisioning policy) via `config.<field> = ...`.
 */
export const config = {
  ...parsed,
  keyFilePath,
  keySource: parsed.keySource as KeySource,
  emailServiceType: parsed.emailServiceType as EmailServiceType,
  attachmentStorageType: parsed.attachmentStorageType as AttachmentStorageType,
  capacityProviderType: parsed.capacityProviderType as CapacityProviderType,
  /** From package.json. Stored/logged on the startup-migration lock; not hashed. */
  apiVersion: packageVersion,
  /** Directory / invite server id; same slug rules as `@faims3/data-model`. */
  conductorServerId: slugify(parsed.conductorInstanceName),
};

export type Config = typeof config;

// ---------------------------------------------------------------------------
// Key file paths (lazy). Filenames match makeInstanceKeys.sh:
//   keys/<host>_{private,public}_key.pem
// ---------------------------------------------------------------------------

/** Ensures keypair exists on disk, auto-generating an RSA 2048 keypair if missing. */
function ensureKeysExist(
  keyHost: string,
  keyDir: string
): {privateKeyPath: string; publicKeyPath: string} {
  const directPriv = `${keyDir}/${keyHost}_private_key.pem`;
  const directPub = `${keyDir}/${keyHost}_public_key.pem`;
  const nestedPriv = `${keyDir}/keys/${keyHost}_private_key.pem`;
  const nestedPub = `${keyDir}/keys/${keyHost}_public_key.pem`;

  if (existsSync(directPriv) && existsSync(directPub)) {
    return {privateKeyPath: directPriv, publicKeyPath: directPub};
  }
  if (existsSync(nestedPriv) && existsSync(nestedPub)) {
    return {privateKeyPath: nestedPriv, publicKeyPath: nestedPub};
  }

  console.log(
    `RSA signing keys for host '${keyHost}' not found in '${keyDir}'. Auto-generating keypair...`
  );
  try {
    mkdirSync(keyDir, {recursive: true});
    const {privateKey, publicKey} = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: {type: 'spki', format: 'pem'},
      privateKeyEncoding: {type: 'pkcs8', format: 'pem'},
    });
    writeFileSync(directPriv, privateKey, {mode: 0o600});
    writeFileSync(directPub, publicKey, {mode: 0o644});
    console.log(
      `Successfully generated RSA keypair at:\n  Private: ${directPriv}\n  Public: ${directPub}`
    );
    return {privateKeyPath: directPriv, publicKeyPath: directPub};
  } catch (err) {
    console.error(`Failed to auto-generate RSA keypair in '${keyDir}':`, err);
  }

  if (existsSync(directPriv))
    return {privateKeyPath: directPriv, publicKeyPath: directPub};
  if (existsSync(nestedPriv))
    return {privateKeyPath: nestedPriv, publicKeyPath: nestedPub};

  throw new Error(
    `Private/Public key files for host '${keyHost}' do not exist in '${keyDir}'. Please run makeInstanceKeys.sh to generate keys.`
  );
}

/** Absolute path to the PEM private key used for JWT signing. */
export function privateKeyPath(): string {
  return ensureKeysExist(config.keyFileHost, config.keyFilePath).privateKeyPath;
}

/** Absolute path to the PEM public key paired with `privateKeyPath()`. */
export function publicKeyPath(): string {
  return ensureKeysExist(config.keyFileHost, config.keyFilePath).publicKeyPath;
}

/**
 * Fail-fast local checks before the health listener binds. No Couch.
 * FILE keys are also validated when {@link keyService} is constructed.
 */
export function assertLocalStartupConfig(): void {
  if (config.keySource === KeySource.FILE) {
    privateKeyPath();
    publicKeyPath();
    return;
  }
  if (config.keySource === KeySource.ENV) {
    const privateKey = process.env.PRIVATE_SIGNING_KEY?.trim();
    const publicKey = process.env.PUBLIC_SIGNING_KEY?.trim();
    if (!privateKey || !publicKey) {
      throw new Error(
        'PRIVATE_SIGNING_KEY or PUBLIC_SIGNING_KEY environment variable not set but KEY_SOURCE is ENV'
      );
    }
  }
}

/** Signing-key singleton. */
export const keyService: IKeyService = getKeyService(config.keySource);

/** Email singleton. Tests may stub methods on this instance. */
export const emailService: IEmailService = createEmailService({
  serviceType: config.emailServiceType,
  emailConfig: config.email,
  serviceConfig:
    config.emailServiceType === EmailServiceType.SMTP ? config.smtp : undefined,
});

/** Attachment-storage singleton. Tests may stub methods on this instance. */
export const attachmentStorageService: IAttachmentStorageService =
  createAttachmentStorageService({
    serviceType: config.attachmentStorageType,
    config: config.attachmentStorage,
  });
