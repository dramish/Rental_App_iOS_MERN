/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/test/**/*.test.ts'],
  setupFiles: ['<rootDir>/test/env.ts'],
  testTimeout: 30000,
  // jose v6 is ESM-only and Jest runs CommonJS, so `import 'jose'` fails with "Must use import to load ES Module".
  // Compile .ts and jose's .js with ts-jest instead of ignoring node_modules/jose.
  transform: { '^.+\\.(ts|js)$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.jest.json' }] },
  transformIgnorePatterns: ['/node_modules/(?!jose/)'],
};
