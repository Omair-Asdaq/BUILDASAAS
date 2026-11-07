import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { App } from '../App.js';
import { CliProvider } from '../hooks.js';
import { Compose } from '../screens/Compose.js';
import { Harness } from '../screens/Harness.js';
import { Dialog, ToastProvider } from '../components/ui.js';
import { installBridge } from './bridge.js';

function renderWithProviders(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <CliProvider>
          <MemoryRouter>{ui}</MemoryRouter>
        </CliProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

function DialogHost(): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open dialog
      </button>
      <Dialog
        open={open}
        title="A dialog"
        description="It should trap focus and return it on close."
        onClose={() => setOpen(false)}
      >
        <button type="button">Inside</button>
      </Dialog>
    </div>
  );
}

describe('renderer surfaces', () => {
  it('opens the workspace from onboarding and shows the empty results state', async () => {
    installBridge({ settings: { repoRoot: null, onboardingDone: false } });
    render(<App />);
    const open = await screen.findByRole('button', { name: /Enter BUILDASAAS/ });
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(open);
    expect(await screen.findByRole('heading', { name: 'Overview', level: 1 })).toBeTruthy();
    expect(await screen.findByText('No runs yet')).toBeTruthy();
  });

  it('shows the harness empty state with two next actions', async () => {
    installBridge({ settings: { repoRoot: 'C:/repo', onboardingDone: true, harnessDir: null } });
    renderWithProviders(<Harness />);
    expect(await screen.findByText('No harness selected')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Choose harness folder/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Create starter harness/ })).toBeTruthy();
  });

  it('refuses compose before an output folder is chosen and does not call the main process', async () => {
    const bridge = installBridge({
      settings: { repoRoot: 'C:/repo', onboardingDone: true, harnessDir: 'C:/repo/harness' },
    });
    renderWithProviders(<Compose />);
    await waitFor(() => {
      expect(screen.getAllByText('C:/repo/harness').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText('Choose an output folder.')).toBeTruthy();
    expect(bridge.harness.compose).not.toHaveBeenCalled();
  });

  it('restores an unsubmitted compose draft after leaving the screen', async () => {
    installBridge({
      settings: { repoRoot: 'C:/repo', onboardingDone: true, harnessDir: 'C:/repo/harness' },
    });
    const first = renderWithProviders(<Compose />);
    fireEvent.click(screen.getByRole('button', { name: 'Paste' }));
    fireEvent.change(screen.getByLabelText('Probe JSON'), {
      target: { value: '{"reference":{"taskId":"draft"}}' },
    });
    first.unmount();
    renderWithProviders(<Compose />);
    const restored = (await screen.findByLabelText('Probe JSON')) as HTMLTextAreaElement;
    expect(restored.value).toBe('{"reference":{"taskId":"draft"}}');
  });

  it('traps focus in a dialog and returns it on Escape', async () => {
    renderWithProviders(<DialogHost />);
    const opener = screen.getByRole('button', { name: 'Open dialog' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Close dialog/ }));
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });
});
