import { describe, expect, it } from 'vitest';
import { decideRunnerWake, toTime } from './watch-runner.mjs';

const NOW = Date.parse('2025-06-01T12:00:00Z');
const minutes = (n: number) => n * 60_000;

function row(overrides: Record<string, unknown> = {}) {
  return {
    status: 'created',
    pump_status: 'idle',
    planned_start_time: null,
    updated_at: new Date(NOW - minutes(1)),
    ...overrides,
  };
}

const defaults = { lookbackMs: minutes(15), leadMs: minutes(10) };

describe('toTime', () => {
  it('accepts Date objects and ISO strings and rejects junk', () => {
    expect(toTime(new Date(NOW))).toBe(NOW);
    expect(toTime('2025-06-01T12:00:00Z')).toBe(NOW);
    expect(toTime(null)).toBeNull();
    expect(toTime('not a date')).toBeNull();
  });
});

describe('decideRunnerWake', () => {
  it('wakes on a running pump regardless of other columns', () => {
    const rows = [
      row({
        status: 'ENDED',
        pump_status: 'running',
        updated_at: new Date(NOW - minutes(60)),
      }),
    ];
    expect(decideRunnerWake(rows, NOW, defaults)).toBe(true);
  });

  it('never wakes for archived streams', () => {
    for (const status of ['ENDED', 'VOD']) {
      const rows = [
        row({ status, updated_at: new Date(NOW - minutes(1)) }),
        row({ status, planned_start_time: new Date(NOW + minutes(5)) }),
      ];
      expect(decideRunnerWake(rows, NOW, defaults)).toBe(false);
    }
  });

  it('wakes for recent activity on a non-archived stream', () => {
    expect(
      decideRunnerWake(
        [row({ updated_at: new Date(NOW - minutes(14)) })],
        NOW,
        defaults
      )
    ).toBe(true);
  });

  it('stays down when the last activity is older than the lookback', () => {
    expect(
      decideRunnerWake(
        [row({ updated_at: new Date(NOW - minutes(20)) })],
        NOW,
        defaults
      )
    ).toBe(false);
  });

  it('wakes ahead of an imminent planned start', () => {
    expect(
      decideRunnerWake(
        [
          row({
            updated_at: new Date(NOW - minutes(60)),
            planned_start_time: new Date(NOW + minutes(9)),
          }),
        ],
        NOW,
        defaults
      )
    ).toBe(true);
  });

  it('stays up for a while after a planned start that already passed', () => {
    expect(
      decideRunnerWake(
        [
          row({
            updated_at: new Date(NOW - minutes(60)),
            planned_start_time: new Date(NOW - minutes(10)),
          }),
        ],
        NOW,
        defaults
      )
    ).toBe(true);
  });

  it('ignores a planned start that is too far ahead or long past', () => {
    const rows = (planned: number) => [
      row({
        updated_at: new Date(NOW - minutes(60)),
        planned_start_time: new Date(NOW + planned),
      }),
    ];
    expect(decideRunnerWake(rows(minutes(30)), NOW, defaults)).toBe(false);
    expect(decideRunnerWake(rows(-minutes(30)), NOW, defaults)).toBe(false);
  });

  it('accepts ISO strings for timestamps', () => {
    expect(
      decideRunnerWake(
        [row({ updated_at: '2025-06-01T11:50:00Z' })],
        NOW,
        defaults
      )
    ).toBe(true);
  });
});
