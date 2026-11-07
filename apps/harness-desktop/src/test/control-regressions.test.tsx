import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONTROL_SETTINGS } from '../../shared/ipc.js';
import type { ChatTurnResult, ServiceLog } from '../../shared/ipc.js';
import { validateCosts } from '../../shared/control-validation.js';
import { ToastProvider } from '../components/ui.js';
import { useServiceLogs } from '../control/hooks.js';
import { formatCommand, parseCommandLines } from '../screens/control/ControlSettings.js';
import { Orchestrator } from '../screens/control/Orchestrator.js';
import { installBridge } from './bridge.js';

function mount(ui: React.ReactElement) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToastProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('review regressions', () => {
  it('rejects zero budgets and unpaired prices, while allowing a free cache rate', () => {
    expect(
      validateCosts({ ...DEFAULT_CONTROL_SETTINGS, costCapUsd: 0, runBudgetUsd: 0 }),
    ).toHaveProperty('costCapUsd');
    expect(
      validateCosts({
        ...DEFAULT_CONTROL_SETTINGS,
        model: { ...DEFAULT_CONTROL_SETTINGS.model, priceIn: 1, priceOut: null },
      }),
    ).toHaveProperty('model.priceOut');
    expect(
      validateCosts({
        ...DEFAULT_CONTROL_SETTINGS,
        model: { ...DEFAULT_CONTROL_SETTINGS.model, priceIn: 0, priceOut: 1 },
      }),
    ).toHaveProperty('model.priceIn');
    expect(
      validateCosts({
        ...DEFAULT_CONTROL_SETTINGS,
        model: { ...DEFAULT_CONTROL_SETTINGS.model, priceIn: 1, priceOut: 2, priceCachedIn: 0 },
      }),
    ).toEqual({});
  });

  it('round-trips saved quoted commands and reports unfinished quotes', () => {
    const command = [
      'node',
      '-e',
      'console.log("ok")',
      'C:\\some folder\\file',
      '',
      'line\nnext',
      '\t',
    ];
    expect(parseCommandLines(formatCommand(command))).toEqual({ commands: [command], error: null });
    expect(parseCommandLines('node -e "unfinished').error).toMatch(/Close the quoted/);
  });

  it('restores review buttons after remount and enables chat with the dedicated OpenAI credential', async () => {
    const bridge = installBridge({
      settings: {
        onboardingDone: true,
        control: {
          ...DEFAULT_CONTROL_SETTINGS,
          model: {
            ...DEFAULT_CONTROL_SETTINGS.model,
            provider: 'openai',
            baseUrl: 'https://test.invalid',
            model: 'test',
          },
        },
      },
    });
    bridge.secrets.status = vi.fn(async () => ({
      apiToken: false,
      modelApiKey: false,
      reviewModelApiKey: false,
      openaiApiKey: true,
      anthropicApiKey: false,
      googleApiKey: false,
      searchApiKey: false,
    }));
    let snapshot: ChatTurnResult = {
      conversationId: 'chat-1',
      messages: [],
      pending: null,
      error: null,
    };
    bridge.chat.history = vi.fn(async () => snapshot);
    const first = mount(<Orchestrator />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), {
      target: { value: 'Hello' },
    });
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    first.unmount();
    const call = {
      id: 'call',
      name: 'stop_services',
      arguments: {},
      risk: 'mutate' as const,
      status: 'pending' as const,
    };
    snapshot = {
      conversationId: 'chat-1',
      messages: [
        {
          id: 'message',
          role: 'assistant',
          content: 'Review',
          at: new Date().toISOString(),
          toolCalls: [call],
        },
      ],
      pending: { conversationId: 'chat-1', toolCalls: [call] },
      error: null,
    };
    mount(<Orchestrator />);
    fireEvent.click(await screen.findByRole('button', { name: 'Review and confirm' }));
    expect(await screen.findByRole('dialog', { name: 'Confirm tool calls' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await waitFor(() =>
      expect(bridge.chat.confirm).toHaveBeenCalledWith({
        conversationId: 'chat-1',
        approved: false,
      }),
    );
  });

  it('shows new service logs after clearing a full rolling buffer', async () => {
    const bridge = installBridge();
    const log: ServiceLog = { source: 'api', stream: 'stdout', text: 'old', at: '2026-01-01' };
    bridge.services.logs = vi.fn(async () => Array.from({ length: 2_000 }, () => log));
    let receive: (log: ServiceLog) => void = () => undefined;
    bridge.services.onLog = (callback) => {
      receive = callback;
      return () => undefined;
    };
    function LogView() {
      const { logs, clear } = useServiceLogs();
      return (
        <>
          <button onClick={() => void clear()}>Clear</button>
          <output>
            {logs.length}:{logs.at(-1)?.text}
          </output>
        </>
      );
    }
    mount(<LogView />);
    await screen.findByText('2000:old');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await screen.findByText('0:');
    act(() => receive({ ...log, text: 'new' }));
    expect(screen.getByText('1:new')).toBeTruthy();
  });
});
