import { gatewayKeyProblem, type KeyStatus } from '../src/key-check.js';

// The start-up check on the gateway's own key (ADR 0012). main.ts refuses
// to start when this returns a problem.
describe('gatewayKeyProblem', () => {
  const live = (role: string, agents: string[] = []): KeyStatus => ({
    live: true,
    tenantId: 't',
    role,
    agents,
  });

  it('accepts a live gateway key bound to every agent', () => {
    expect(gatewayKeyProblem(live('gateway', ['a', 'b']), ['a', 'b'])).toBeNull();
  });

  it('refuses an agent key or an admin key', () => {
    expect(gatewayKeyProblem(live('agent'), ['a'])).toMatch(/needs a gateway key/);
    expect(gatewayKeyProblem(live('admin'), ['a'])).toMatch(/needs a gateway key/);
  });

  it('names the agents the key is not bound to', () => {
    expect(gatewayKeyProblem(live('gateway', ['a']), ['a', 'b', 'c'])).toMatch(
      /not bound to: b, c/,
    );
  });

  it('refuses a revoked key and one Riskbound cannot vouch for', () => {
    expect(
      gatewayKeyProblem({ live: false, reason: 'revoked', detail: '401' }, ['a']),
    ).toMatch(/revoked/);
    expect(
      gatewayKeyProblem({ live: false, reason: 'unavailable', detail: 'down' }, ['a']),
    ).toMatch(/could not confirm/);
  });
});
