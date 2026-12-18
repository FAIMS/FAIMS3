// SPDX-License-Identifier: Apache-2.0
/**
 * @file Component tests for the expression syntax quick reference.
 */
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it} from 'vitest';
import {ExpressionSyntaxHelp} from './ExpressionSyntaxHelp';

const DOCS_URL = 'https://docs.example.org/computed.html';

describe('ExpressionSyntaxHelp', () => {
  afterEach(() => cleanup());

  it('starts collapsed with the full guide link showing', () => {
    render(<ExpressionSyntaxHelp isText={false} docsUrl={DOCS_URL} />);

    const toggle = screen.getByRole('button', {name: /Show syntax reference/});
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Join text')).toBeNull();

    const link = screen.getByRole('link', {name: /Full syntax guide/});
    expect(link.getAttribute('href')).toBe(DOCS_URL);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('opens the reference from the toggle', () => {
    render(<ExpressionSyntaxHelp isText={false} docsUrl={DOCS_URL} />);

    fireEvent.click(
      screen.getByRole('button', {name: /Show syntax reference/})
    );

    const toggle = screen.getByRole('button', {name: /Hide syntax reference/});
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Join text')).toBeTruthy();
    expect(screen.getByText('isBlank({Depth})')).toBeTruthy();
    expect(screen.getByText(/The result must be a number\./)).toBeTruthy();
  });

  it('names text as the result type for Computed Text', () => {
    render(<ExpressionSyntaxHelp isText docsUrl={DOCS_URL} />);

    fireEvent.click(
      screen.getByRole('button', {name: /Show syntax reference/})
    );
    expect(screen.getByText(/The result must be text\./)).toBeTruthy();
  });
});
