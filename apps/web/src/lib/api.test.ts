import { describe, expect, it } from 'vitest';
import { badgeClass, DEMO_ACCOUNTS, formatCents } from './api';

describe('MediCore frontend utilities', () => {
  it('exposes all 7 synthetic hospital roles', () => {
    const roles = new Set(DEMO_ACCOUNTS.map((a) => a.role));
    expect(roles.size).toBe(7);
    expect(roles.has('patient')).toBe(true);
    expect(roles.has('receptionist')).toBe(true);
    expect(roles.has('doctor')).toBe(true);
    expect(roles.has('nurse')).toBe(true);
    expect(roles.has('lab_tech')).toBe(true);
    expect(roles.has('billing')).toBe(true);
    expect(roles.has('admin')).toBe(true);
  });

  it('formats invoice cents and maps status badge classes safely', () => {
    expect(formatCents(16500, 'USD')).toBe('$165.00');
    expect(badgeClass('paid')).toContain('emerald');
    expect(badgeClass('critical')).toContain('rose');
    expect(badgeClass('pending')).toContain('amber');
  });
});
