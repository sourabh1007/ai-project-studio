import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { NetworkActivitySection } from './network-activity-section.js';

afterEach(cleanup);

it('renders the network activity heading by default', () => {
  render(<NetworkActivitySection />);
  expect(screen.getByRole('heading', { name: 'Network activity' })).toBeInTheDocument();
  expect(screen.getByText(/integrations/)).toBeInTheDocument();
});

it('renders the integration inventory without the heading when embedded', () => {
  render(<NetworkActivitySection embedded />);
  expect(screen.queryByRole('heading', { name: 'Network activity' })).toBeNull();
  expect(screen.getByText(/every outbound integration/i)).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Credentials & secrets' })).toBeInTheDocument();
});

it('adds one screen-reader heading to a collapsible host and removes it on unmount', () => {
  const host = document.createElement('div');
  host.className = 'settings-collapsible-body';
  document.body.append(host);
  try {
    const first = render(<NetworkActivitySection embedded />, { container: host.appendChild(document.createElement('div')) });
    const second = render(<NetworkActivitySection embedded />, { container: host.appendChild(document.createElement('div')) });
    expect(host.querySelectorAll('[data-embedded-heading="network-activity"]')).toHaveLength(1);
    expect(host.firstElementChild).toHaveTextContent('Network activity');
    second.unmount();
    first.unmount();
    expect(host.querySelector('[data-embedded-heading="network-activity"]')).toBeNull();
  } finally {
    host.remove();
  }
});