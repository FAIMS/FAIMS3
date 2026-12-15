/** @type {import('jest').Config} */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const cpus =
  typeof os.availableParallelism === 'function'
    ? os.availableParallelism()
    : os.cpus().length;

const swcrc = JSON.parse(
  fs.readFileSync(path.join(__dirname, '.swcrc'), 'utf8')
);
((swcrc.jsc ??= {}).experimental ??= {}).plugins = [
  ['@swc-contrib/mut-cjs-exports', {}],
];

module.exports = {
  testEnvironment: 'node',
  maxWorkers: process.env.TURBO_HASH
    ? Math.max(1, Math.floor(cpus / 2))
    : '100%',
  testPathIgnorePatterns: ['build'],
  transform: {
    '^.+\\.tsx?$': ['@swc/jest', swcrc],
  },
};
