import { describe, expect, it } from 'vitest';
import { relaxableKinds, requiresApproval } from '../src/ai/policy.ts';
import { inQuietHours } from '../src/scheduler/time.ts';

describe('approval policy', () => {
  it('asks by default and stops asking only for kinds the owner relaxed', () => {
    expect(requiresApproval({ autoApprove: [] }, 'send_message')).toBe(true);
    expect(requiresApproval({ autoApprove: ['send_message'] }, 'send_message')).toBe(false);
  });

  it('always asks about money, account security and unclassified plugin calls, whatever the settings say', () => {
    const user = { autoApprove: ['payment', 'account_security', 'plugin_write'] };
    expect(requiresApproval(user, 'payment')).toBe(true);
    expect(requiresApproval(user, 'account_security')).toBe(true);
    expect(relaxableKinds()).not.toContain('payment');
    expect(requiresApproval(user, 'plugin_write')).toBe(true);
    expect(relaxableKinds()).not.toContain('plugin_write');
  });
});

describe('quiet hours', () => {
  it('wraps past midnight in the owner time zone (Baku is UTC+4)', () => {
    expect(inQuietHours(new Date('2026-12-15T19:00:00Z'), 22, 9)).toBe(true); // 23:00
    expect(inQuietHours(new Date('2026-12-15T03:00:00Z'), 22, 9)).toBe(true); // 07:00
    expect(inQuietHours(new Date('2026-12-15T06:00:00Z'), 22, 9)).toBe(false); // 10:00
  });
});
