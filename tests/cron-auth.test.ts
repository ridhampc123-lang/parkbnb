import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { authorizeCronRequest } from '../src/lib/cron/auth';

describe('Cron endpoint authorization', () => {
  it('returns a configuration error when CRON_SECRET is missing', () => {
    assert.deepEqual(authorizeCronRequest('Bearer token', ''), {
      authorized: false,
      status: 503,
      error: 'Cron authentication is not configured',
    });
  });

  it('rejects missing and malformed authorization headers', () => {
    assert.equal(authorizeCronRequest(null, 'expected-secret').authorized, false);
    assert.equal(authorizeCronRequest('Basic expected-secret', 'expected-secret').authorized, false);
  });

  it('accepts a matching bearer secret and rejects mismatched secrets', () => {
    assert.deepEqual(authorizeCronRequest('Bearer expected-secret', 'expected-secret'), {
      authorized: true,
    });
    assert.equal(authorizeCronRequest('Bearer incorrect-secret', 'expected-secret').authorized, false);
  });
});
