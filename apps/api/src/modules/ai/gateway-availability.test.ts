import { describe, expect, it } from 'vitest';
import { GatewayAvailability, retryDelay } from './gateway-availability';

describe('recent platform observations', () => {
  it('keeps disabled, unverified and stale states distinct from active failures', () => {
    let now = 100;
    const tracker = new GatewayAvailability(() => now);
    expect(tracker.status(false, true)).toMatchObject({ gateway: 'disabled', apiConfigured: true });
    expect(tracker.status(true, false).gateway).toBe('unknown');
    tracker.record('a');
    expect(tracker.status(true, false).gateway).toBe('ready');
    tracker.record('a','model');
    expect(tracker.status(true, false).blockedModels).toEqual(['a']);
    expect(() => tracker.assertAllowed('a')).toThrow('当前模型');
    tracker.assertAllowed('b');
    tracker.record('b','client');
    tracker.record('a');
    expect(tracker.status(true, false).gateway).toBe('blocked');
    expect(() => tracker.assertAllowed('b')).toThrow('授权');
    now += 300_000;
    tracker.assertAllowed('a');
    expect(tracker.status(true, false)).toMatchObject({ gateway: 'unknown', blockedModels: [] });
  });
  it('honors the retry window for the connection without a background call', () => {
    let now = 0;
    const tracker = new GatewayAvailability(() => now);
    tracker.record('a','rate',retryDelay('5'));
    now = 4999;
    expect(() => tracker.assertAllowed('b')).toThrow('限流');
    now++;
    tracker.assertAllowed('b');
    expect(retryDelay(new Date(10_000).toUTCString(), 2000)).toBe(8000);
  });
});
