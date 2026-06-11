// Tests for the shared AnswerView: grounded, declined, and clarify textures
// render from a prop with no data fetching. No em dashes (CLAUDE.md).
import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';

import { renderUi } from './render';
import AnswerView from '../feature/AnswerView';
import type { UiQueryAnswer } from '../types';

const grounded: UiQueryAnswer = {
  declined: false,
  answer: 'Your last invoice was paid.',
  citations: [
    { statement: 'Invoice 42 marked paid', breadcrumb: { permalink: 'https://x.test/i/42' } },
  ],
  freshness: { label: 'as of last sync now', perSource: [{ provider: 'STRIPE' }] },
  coverage: { earliestCovered: '2026-01-01' },
};

describe('AnswerView', () => {
  it('renders a grounded answer with citations and freshness', () => {
    renderUi(<AnswerView answer={grounded} />);
    expect(screen.getByTestId('answer-grounded')).toHaveTextContent('last invoice was paid');
    expect(screen.getByTestId('freshness-stamp')).toBeInTheDocument();
    expect(screen.getByTestId('citation-0')).toHaveTextContent('Invoice 42 marked paid');
    expect(screen.getByTestId('citation-source-0')).toHaveAttribute('href', 'https://x.test/i/42');
  });

  it('renders a declined answer as a first-class texture, not a toast', () => {
    const declined: UiQueryAnswer = {
      declined: true,
      reason: 'no-grounding',
      answer: '',
      citations: [],
      freshness: { label: 'x', perSource: [] },
      coverage: {},
    };
    renderUi(<AnswerView answer={declined} />);
    expect(screen.getByTestId('answer-declined')).toBeInTheDocument();
    expect(screen.getByTestId('decline-no-grounding')).toHaveTextContent('Nothing is connected');
  });

  it('shows a Reconnect link on a stale decline', () => {
    const stale: UiQueryAnswer = {
      declined: true,
      reason: 'stale',
      answer: '',
      citations: [],
      freshness: { label: 'x', perSource: [{ provider: 'GMAIL', actionRequired: true }] },
      coverage: {},
    };
    renderUi(<AnswerView answer={stale} />);
    expect(screen.getByRole('link', { name: 'Reconnect' })).toHaveAttribute('href', '/connections');
    expect(screen.getByTestId('answer-stale-flag')).toHaveTextContent('Gmail');
  });

  it('renders a clarify as chips without grounded chrome', () => {
    const clarify: UiQueryAnswer = {
      declined: false,
      clarifying: true,
      answer: 'Which account?',
      options: [{ ref: 'a', label: 'Acme' }],
      citations: [],
      freshness: { label: 'x', perSource: [] },
      coverage: {},
    };
    renderUi(<AnswerView answer={clarify} />);
    expect(screen.getByTestId('answer-clarify-card')).toBeInTheDocument();
    expect(screen.queryByTestId('freshness-stamp')).not.toBeInTheDocument();
  });
});
