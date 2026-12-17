import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StageProgress } from './stage-progress.js';

describe('StageProgress', () => {
  it('renders nothing when there are no stages', () => {
    const { container } = render(<StageProgress stages={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('labels each stage segment with its status', () => {
    render(
      <StageProgress
        stages={[
          { id: 'a', label: 'Problem', status: 'done' },
          { id: 'b', label: 'Graph', status: 'failed' },
        ]}
      />,
    );
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow');
    expect(screen.getByTitle('Problem: Done')).toBeInTheDocument();
    expect(screen.getByTitle('Graph: Failed')).toBeInTheDocument();
  });
});
