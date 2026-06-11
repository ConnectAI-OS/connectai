// Tests for the shared format helpers (when / expiryNote). No em dashes (CLAUDE.md).
import { describe, it, expect } from 'vitest';
import { when, expiryNote } from '../lib/format';

describe('format helpers', () => {
  it('when() renders a date or "never" for null/invalid', () => {
    expect(when(null)).toBe('never');
    expect(when(undefined)).toBe('never');
    expect(when('not-a-date')).toBe('never');
    expect(when('2026-01-02T03:04:05.000Z')).not.toBe('never');
  });

  it('expiryNote() distinguishes no-expiry, expired, and future', () => {
    expect(expiryNote(null)).toBe('no expiry');
    const past = new Date(Date.now() - 86_400_000).toISOString();
    expect(expiryNote(past)).toBe('expired');
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(expiryNote(future)).toMatch(/^expires /);
  });
});
