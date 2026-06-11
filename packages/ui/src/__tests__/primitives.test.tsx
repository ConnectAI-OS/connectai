// Smoke + unit tests for the @connectai/ui presentational primitives and pure
// helpers. No em dashes (CLAUDE.md).
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { renderUi } from './render';
import ViewSourceLink from '../primitives/ViewSourceLink';
import ClarifyChips from '../primitives/ClarifyChips';
import { declineText, declineAction, hasConnectedSources } from '../lib/declineText';
import { providerLabel, freshnessLabel } from '../lib/freshness';
import type { UiQueryAnswer } from '../types';

describe('ViewSourceLink', () => {
  it('renders a "view source" link when the breadcrumb has an http permalink', () => {
    renderUi(
      <ViewSourceLink breadcrumb={{ permalink: 'https://example.com/x' }} testId="vs" />,
    );
    const link = screen.getByTestId('vs');
    expect(link).toHaveAttribute('href', 'https://example.com/x');
    expect(link).toHaveTextContent('view source');
  });

  it('degrades honestly when there is no permalink', () => {
    renderUi(<ViewSourceLink breadcrumb={{ provider: 'GMAIL' }} testId="vs" />);
    expect(screen.getByTestId('vs-dead')).toHaveTextContent('source no longer available');
  });
});

describe('ClarifyChips', () => {
  const clarify: UiQueryAnswer = {
    declined: false,
    clarifying: true,
    answer: 'Which one?',
    options: [
      { ref: 'a', label: 'Option A' },
      { ref: 'b', label: 'Option B' },
    ],
    citations: [],
    freshness: { label: 'fresh', perSource: [] },
    coverage: {},
  };

  it('renders the question and option chips', () => {
    renderUi(<ClarifyChips answer={clarify} />);
    expect(screen.getByTestId('answer-clarify')).toHaveTextContent('Which one?');
    expect(screen.getByTestId('clarify-option-0')).toHaveTextContent('Option A');
  });

  it('invokes onOption with the chosen option on click', async () => {
    const onOption = vi.fn();
    renderUi(<ClarifyChips answer={clarify} onOption={onOption} />);
    await userEvent.click(screen.getByTestId('clarify-option-1'));
    expect(onOption).toHaveBeenCalledWith({ ref: 'b', label: 'Option B' });
  });
});

describe('pure helpers', () => {
  it('providerLabel maps enums and passes through unknowns', () => {
    expect(providerLabel('GMAIL')).toBe('Gmail');
    expect(providerLabel('GOOGLE_CALENDAR')).toBe('Google Calendar');
    expect(providerLabel('UNKNOWN_X')).toBe('UNKNOWN_X');
  });

  it('freshnessLabel handles pending and a valid timestamp', () => {
    expect(freshnessLabel(null)).toBe('as of last sync (pending)');
    expect(freshnessLabel('not-a-date')).toBe('as of last sync (pending)');
    expect(freshnessLabel('2026-01-01T00:00:00.000Z')).toContain('as of last sync');
  });

  it('declineText splits no-grounding on connected, and covers every reason', () => {
    expect(declineText('no-grounding', false)).toContain('Nothing is connected');
    expect(declineText('no-grounding', true)).toContain('connected data');
    expect(declineText('coverage-limit', true)).toContain('outside the window');
    expect(declineText('stale', true)).toContain('needs reconnecting');
    expect(declineText('ambiguous', true)).toContain('narrow the question');
    // Ported from main: capability-gap and service-unavailable now have DEDICATED copy
    // (not the no-grounding fall-through), distinguishing "a source is not connected" and
    // "the engine is down" from "searched and found nothing".
    expect(declineText('capability-gap', true)).toContain('have not connected yet');
    expect(declineText('service-unavailable', true)).toContain('analysis engine');
  });

  it('declineAction returns a CTA only for actionable reasons', () => {
    expect(declineAction('capability-gap')).toEqual({ label: 'Connect a source', to: '/connections' });
    expect(declineAction('stale')).toEqual({ label: 'Reconnect', to: '/connections' });
    expect(declineAction('no-grounding')).toBeNull();
    expect(declineAction('service-unavailable')).toBeNull();
  });

  it('hasConnectedSources reads the freshness perSource list', () => {
    const base = { label: 'x', perSource: [] };
    expect(
      hasConnectedSources({
        declined: true,
        answer: '',
        citations: [],
        freshness: base,
        coverage: {},
      }),
    ).toBe(false);
    expect(
      hasConnectedSources({
        declined: true,
        answer: '',
        citations: [],
        freshness: { label: 'x', perSource: [{ provider: 'GMAIL' }] },
        coverage: {},
      }),
    ).toBe(true);
  });
});
