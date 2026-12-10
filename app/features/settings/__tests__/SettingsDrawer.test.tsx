import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SettingsDrawer from '../SettingsDrawer';
import { DEFAULT_MODE } from '../../../data/sessionModes';
import { DEFAULT_INSTRUCTOR_SETTINGS } from '../../../types/instructorVideo';
import { DEFAULT_RENDERER_SETTINGS } from '../../../types/renderer';
import type { MergeResult } from '../../../lib/sessionLedger';

const mergeResult = (overrides: Partial<MergeResult> = {}): MergeResult => ({
  envelope: { version: 1, sessions: [] },
  imported: 0,
  duplicates: 0,
  conflicts: 0,
  capDiscarded: 0,
  baseline: 'none',
  ...overrides,
});

const makeProps = () => ({
  open: true,
  onClose: vi.fn(),
  selectedMode: DEFAULT_MODE,
  settings: { inhale: 4, hold1: 4, exhale: 4, hold2: 4 },
  updateSettings: vi.fn(),
  environmentOverride: 'auto' as const,
  setEnvironmentOverride: vi.fn(),
  canUseInstructor: false,
  instructorSettings: DEFAULT_INSTRUCTOR_SETTINGS,
  updateInstructorSettings: vi.fn(),
  rendererSettings: DEFAULT_RENDERER_SETTINGS,
  updateRendererSettings: vi.fn(),
  effectivePerformanceMode: 'auto' as const,
  isPerformanceForced: false,
  exportLedgerJson: vi.fn(async () => '{"version":1,"sessions":[]}'),
  importLedgerJson: vi.fn(async () => mergeResult()),
  historyError: null as string | null,
});

const chooseFile = (contents: string) => {
  const input = screen.getByLabelText('Import practice history JSON') as HTMLInputElement;
  const file = new File([contents], 'backup.json', { type: 'application/json' });
  fireEvent.change(input, { target: { files: [file] } });
};

describe('SettingsDrawer practice history', () => {
  beforeEach(() => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:history'), revokeObjectURL: vi.fn() }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('says history is saved on this device and offers export and import', () => {
    render(<SettingsDrawer {...makeProps()} />);
    expect(screen.getByRole('dialog', { name: 'Customize Breath' })).toBeTruthy();
    expect(screen.getByText(/saved on this device/i)).toBeTruthy();
    expect(screen.queryByText(/not saved/i)).toBeNull();
    expect(screen.queryByText(/paused/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'EXPORT JSON' })).toBeTruthy();
    expect(screen.getByLabelText('Import practice history JSON')).toBeTruthy();
  });

  it('shows no error line while saving works', () => {
    render(<SettingsDrawer {...makeProps()} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the last write error when saving failed', () => {
    render(<SettingsDrawer {...makeProps()} historyError="Your practice history could not be saved on this device (disk on fire)." />);
    expect(screen.getByRole('alert').textContent).toContain('disk on fire');
  });

  it('exports the stored history as a dated JSON download', async () => {
    const props = makeProps();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<SettingsDrawer {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'EXPORT JSON' }));

    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(props.exportLedgerJson).toHaveBeenCalledTimes(1);
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    expect(blob.type).toBe('application/json');
    expect(await blob.text()).toBe('{"version":1,"sessions":[]}');
    expect(click.mock.contexts[0]).toMatchObject({ download: expect.stringMatching(/^sacred-breath-history-\d{4}-\d{2}-\d{2}\.json$/) });
    expect((await screen.findByRole('status')).textContent).toBe('History exported.');
  });

  it('reports an export that could not read the history', async () => {
    const props = makeProps();
    props.exportLedgerJson.mockRejectedValueOnce(new Error('database closed'));
    render(<SettingsDrawer {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'EXPORT JSON' }));

    expect((await screen.findByRole('status')).textContent).toBe('Export failed: database closed');
  });

  it('merges an imported backup and summarises the result', async () => {
    const props = makeProps();
    props.importLedgerJson.mockResolvedValueOnce(mergeResult({ imported: 3, duplicates: 1, conflicts: 2, capDiscarded: 4, baseline: 'adopted' }));
    render(<SettingsDrawer {...props} />);

    chooseFile('{"version":1,"sessions":[]}');

    expect((await screen.findByRole('status')).textContent).toBe(
      '3 imported, 1 duplicates, 2 timestamp conflicts, 4 discarded by the 500-session cap. Imported baseline adopted.',
    );
    expect(props.importLedgerJson).toHaveBeenCalledWith('{"version":1,"sessions":[]}');
  });

  it('surfaces the validation error for a malformed backup', async () => {
    const props = makeProps();
    props.importLedgerJson.mockRejectedValueOnce(new Error('The selected file is not valid JSON.'));
    render(<SettingsDrawer {...props} />);

    chooseFile('{nope');

    expect((await screen.findByRole('status')).textContent).toBe('Import rejected: The selected file is not valid JSON.');
  });
});
