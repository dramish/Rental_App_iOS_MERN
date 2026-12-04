// The service code imports config/env (which requires an app secret). The eval never signs tokens.
process.env['JWT_ACCESS_SECRET'] ??= 'eval-only-secret-not-used-for-auth';
process.env['LOG_LEVEL'] ??= 'silent';
