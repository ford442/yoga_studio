import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { useFocusRescue } from '../useFocusRescue';

function Harness() {
  const [state, setState] = useState<'idle' | 'gone' | 'disabled'>('idle');
  useFocusRescue('[data-primary-control]');
  return (
    <>
      <button data-primary-control>primary</button>
      {state !== 'gone' && <button onClick={() => setState('gone')}>removes itself</button>}
      <button disabled={state === 'disabled'} onClick={() => setState('disabled')}>disables itself</button>
    </>
  );
}

describe('useFocusRescue', () => {
  it.each(['removes itself', 'disables itself'])('moves focus to the fallback when a control %s', (name) => {
    render(<Harness />);
    const control = screen.getByRole('button', { name });
    control.focus();
    fireEvent.click(control);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'primary' }));
  });
});
