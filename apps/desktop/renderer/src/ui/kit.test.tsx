// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Button, IconButton, Tip, TipProvider } from './buttons';
import { EmptyState, Panel } from './card';
import { Hint, useHintDone } from './explain';
import { ChoiceGroup, Select, TextField } from './fields';
import { Menu, MenuItem } from './menu';
import { Name } from './name';
import { ExpandView, SidePeek } from './overlays';
import { forgetProjectPlaces, PlaceContext, placeKey } from './place';
import { Table, Td, Th } from './table';
import { expectOff } from './tips.testing';

afterEach(() => {
  cleanup();
  forgetProjectPlaces();
});

const variables = [
  { value: 'lwage', label: 'lwage', hint: 'log of hourly wage' },
  { value: 'educ', label: 'educ' },
  { value: 'exper', label: 'exper' },
];

function Outcome() {
  const [value, setValue] = useState<string | null>('lwage');
  return <Select label="Outcome" value={value} onChange={setValue} options={variables} />;
}

test('a cut name is heard whole, though it is drawn in parts', () => {
  render(<button><Name among={['hours_main', 'hours_main_sq']}>hours_main</Name>: 10 missing</button>);
  const name = screen.getByText('main').parentElement;
  expect([name?.children.length, name?.getAttribute('aria-label')]).toEqual([2, 'hours_main']);
});

test('a button that is off takes no press, keeps its focus and its reason through one, and both as it turns on (section 10)', async () => {
  const pressed = vi.fn();
  const draw = (off: string | null) => (
    <TipProvider>
      <Button off={off} onClick={pressed}>
        Add row
      </Button>
    </TipProvider>
  );
  const { rerender } = render(draw('Once the result shows'));
  const button = screen.getByRole('button', { name: 'Add row' });
  await expectOff(button, 'Once the result shows');
  const user = userEvent.setup();
  await user.click(button);
  await user.keyboard('{Enter} ');
  expect(pressed).not.toHaveBeenCalled();
  await waitFor(() => { expect(document.querySelector('.tip')?.textContent).toBe('Once the result shows'); });
  rerender(draw(null));
  expect([document.activeElement, button.getAttribute('aria-disabled'), button.getAttribute('aria-description')]).toEqual([button, 'false', null]);
  await waitFor(() => { expect(document.querySelector('.tip')).toBeNull(); });
  await user.keyboard('{Enter}');
  expect(pressed).toHaveBeenCalledOnce();
});

test('a press on a menu button that is off never opens its menu, though it turns on before the next frame (section 10)', async () => {
  function AddRow({ off }: { off: string | null }) {
    const [open, setOpen] = useState(false);
    return (
      <Menu label="Add a row" open={open} onOpenChange={(next) => { setOpen(next && off === null); }} trigger={<Button off={off}>Add row</Button>}>
        <MenuItem onClick={vi.fn()}>A run</MenuItem>
      </Menu>
    );
  }
  const { rerender } = render(<AddRow off="Once the result shows" />);
  const button = screen.getByRole('button', { name: 'Add row' });
  fireEvent.mouseDown(button);
  fireEvent.mouseUp(button);
  fireEvent.click(button);
  rerender(<AddRow off={null} />);
  // Two frames: base-ui opens a pressed menu in the next one.
  await act(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(button.getAttribute('aria-expanded')).toBe('false');
  await userEvent.setup().click(button);
  expect(await screen.findByRole('menu', { name: 'Add a row' })).toBeTruthy();
});

describe('Select', () => {
  test('shows what to choose until something is, then the choice with its whole text in a tooltip', () => {
    const { rerender } = render(<Select label="Outcome" value={null} placeholder="Choose a variable" onChange={vi.fn()} options={variables} />);
    expect(screen.getByRole('combobox').textContent).toBe('Choose a variable');
    rerender(<Select label="Outcome" value="educ" placeholder="Choose a variable" onChange={vi.fn()} options={variables} />);
    expect([screen.getByRole('combobox').textContent, screen.getByRole('combobox').title]).toEqual(['educ', 'educ']);
  });

  test('shows the choice, opens from the keyboard, and takes another by typing its first letters', async () => {
    const user = userEvent.setup();
    render(<Outcome />);
    const trigger = screen.getByRole('combobox', { name: 'Outcome' });
    expect(trigger.textContent).toContain('lwage');
    trigger.focus();
    await user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('listbox')).toBeTruthy();
    await user.keyboard('ex');
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'exper' }).hasAttribute('data-highlighted')).toBe(true);
    });
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(trigger.textContent).toContain('exper');
    });
  });
});

describe('TextField', () => {
  test('is named by its label and described by its note and its error', () => {
    render(<TextField label="Unit" description="Who one row describes" error="Name the unit to go on." defaultValue="" />);
    const field = screen.getByRole('textbox', { name: 'Unit' });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')?.split(' ').map((id) => document.getElementById(id)?.textContent)).toEqual([
      'Who one row describes',
      'Name the unit to go on.',
    ]);
  });

  test('announces an error that appears, from a region already on the page', () => {
    const { rerender } = render(<TextField label="Unit" defaultValue="" />);
    const region = document.querySelector('[aria-live="polite"]');
    expect(region?.textContent).toBe('');
    rerender(<TextField label="Unit" error="Name the unit to go on." defaultValue="" />);
    expect(document.querySelector('[aria-live="polite"]')).toBe(region);
    expect(region?.textContent).toBe('Name the unit to go on.');
  });

  test('keeps its own id, so the label and notes always point at the field', () => {
    // @ts-expect-error: a caller's id would break the label and aria-describedby.
    render(<TextField id="unit" label="Unit" defaultValue="" />);
    expect(screen.getByRole('textbox', { name: 'Unit' }).id).not.toBe('unit');
  });
});

describe('ChoiceGroup', () => {
  test('is one labelled set of radios: arrow keys move the choice, and Tab leaves the set', async () => {
    const user = userEvent.setup();
    function Sign() {
      const [sign, setSign] = useState<string | null>(null);
      return (
        <>
          <ChoiceGroup
            label="Expected sign"
            value={sign}
            onChange={setSign}
            options={[
              { value: '+', label: 'Positive' },
              { value: '-', label: 'Negative' },
              { value: 'none', label: 'None' },
            ]}
          />
          <Button>After</Button>
        </>
      );
    }
    render(<Sign />);
    expect(screen.getByRole('radiogroup', { name: 'Expected sign' })).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Positive' }));
    expect(screen.getByRole('radio', { name: 'Positive' }).getAttribute('aria-checked')).toBe('true');
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Negative' }).getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Negative' }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'After' }));
  });
});

describe('Table', () => {
  test('marks numeric cells for the right edge and tabular figures, and leaves text cells alone', () => {
    render(
      <Table>
        <thead>
          <tr>
            <Th>Term</Th>
            <Th num>Estimate</Th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <Td>Years of education</Td>
            <Td num>0.07891</Td>
          </tr>
        </tbody>
      </Table>,
    );
    expect(screen.getByRole('columnheader', { name: 'Estimate' }).className).toBe('num');
    expect(screen.getByRole('cell', { name: '0.07891' }).className).toBe('num');
    expect(screen.getByRole('cell', { name: 'Years of education' }).className).toBe('');
  });
});

describe('EmptyState', () => {
  test('says what goes here and offers the one action that fills it', () => {
    const add = vi.fn();
    render(
      <EmptyState icon="tbl" title="No blocks yet" action={<Button onClick={add}>Add a block</Button>}>
        Blocks drop or mark rows; the original data never changes.
      </EmptyState>,
    );
    expect(screen.getByText('No blocks yet')).toBeTruthy();
    screen.getByRole('button', { name: 'Add a block' }).click();
    expect(add).toHaveBeenCalledOnce();
  });
});

describe('Escape', () => {
  // The centred view over the side peek, as a card of Check expanded: each opened with focus on a button that has a tooltip.
  function Peek() {
    const [open, setOpen] = useState(true);
    const [wide, setWide] = useState(false);
    return (
      <TipProvider>
        <SidePeek open={open} onOpenChange={setOpen} title="MLR.5" actions={<IconButton icon="expand" label="Expand" onClick={() => { setWide(true); }} />}>
          <Tip label="A longer word">
            <Button>Short</Button>
          </Tip>
        </SidePeek>
        <ExpandView open={wide} onOpenChange={setWide} title="MLR.5, expanded">
          A table
        </ExpandView>
      </TipProvider>
    );
  }
  const tip = (label: string) => waitFor(() => { expect([...document.querySelectorAll('.tip')].map((t) => t.textContent)).toContain(label); });

  test.each(['Expand', 'Short'])('closes the panel in one press while the tooltip of its %s button shows', async (name) => {
    render(<Peek />);
    act(() => { screen.getByRole('button', { name }).focus(); });
    await tip(name === 'Short' ? 'A longer word' : name);
    await userEvent.setup().keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'MLR.5' })).toBeNull(); });
  });

  test('closes only the view on top, whatever tooltip shows there', async () => {
    const user = userEvent.setup();
    render(<Peek />);
    await user.click(screen.getByRole('button', { name: 'Expand' }));
    const top = await screen.findByRole('dialog', { name: 'MLR.5, expanded' });
    act(() => { within(top).getByRole('button', { name: 'Close' }).focus(); });
    await tip('Close');
    await user.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'MLR.5, expanded' })).toBeNull(); });
    expect(screen.getByRole('dialog', { name: 'MLR.5' })).toBeTruthy();
  });
});

describe('Panel', () => {
  test('is named by its title, folds to its header and comes back folded on the same screen, open on another', async () => {
    const user = userEvent.setup();
    const checkScreen = placeKey(true, 'estimand/t1/check');
    const panel = (key: string) => (
      <PlaceContext value={key}>
        <Panel id="history" title="History">
          <p>Run 1</p>
        </Panel>
      </PlaceContext>
    );
    const first = render(panel(checkScreen));
    expect(screen.getByRole('region', { name: 'History' })).toBeTruthy();
    expect(screen.getByText('Run 1')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Hide History' }));
    expect(screen.getByRole('button', { name: 'Show History' }).getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => {
      expect(screen.queryByText('Run 1')).toBeNull();
    });
    first.unmount();
    render(panel(checkScreen));
    expect(screen.queryByText('Run 1')).toBeNull();
    cleanup();
    render(panel(placeKey(true, 'estimand/t1/model')));
    expect(screen.getByText('Run 1')).toBeTruthy();
  });
});

describe('Hint', () => {
  let saved: { explanations: string; tipsDone: string[]; updateDismissed: string | null; sidebarWidth: number; projectViews: object }[];
  beforeEach(() => {
    saved = [];
    vi.stubGlobal('ceteris', {
      invoke: (channel: string, input: unknown) => {
        if (channel === 'settings:set') saved.push(input as (typeof saved)[number]);
        const answers: Record<string, unknown> = {
          'settings:get': { explanations: 'concise', tipsDone: ['press-plus'], updateDismissed: null, sidebarWidth: 272, projectViews: {} },
          'project:recent': [],
          'groups:list': [],
          'project:archived': [],
          'sidebar:get': { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } },
          'project:recoverable': [],
        };
        return Promise.resolve(answers[channel]);
      },
      on: () => () => undefined,
    });
  });

  test('shows nothing until the settings have loaded, so a retired hint never flashes', async () => {
    const settings = Promise.withResolvers<unknown>();
    const invoke = (window as unknown as { ceteris: { invoke: (channel: string, input?: unknown) => Promise<unknown> } }).ceteris.invoke;
    vi.stubGlobal('ceteris', { invoke: (channel: string, input: unknown) => (channel === 'settings:get' ? settings.promise : invoke(channel, input)), on: () => () => undefined });
    render(<Hint id="drag-variable">Drag a variable in</Hint>);
    expect(screen.queryByText('Drag a variable in')).toBeNull();
    await act(async () => {
      settings.resolve({ explanations: 'concise', tipsDone: ['press-plus'], updateDismissed: null, sidebarWidth: 272, projectViews: {} });
      await settings.promise;
    });
    expect(screen.getByText('Drag a variable in')).toBeTruthy();
  });

  test('shows until its action is first done, hidden from screen readers, and retires for good', async () => {
    function Equation() {
      const done = useHintDone('drag-variable');
      return (
        <>
          <Hint id="drag-variable">Drag a variable in</Hint>
          <Hint id="press-plus">Press + to build a new variable</Hint>
          <button aria-label="Add lwage to the equation" onClick={done}>
            lwage
          </button>
        </>
      );
    }
    render(<Equation />);
    await act(() => Promise.resolve());
    expect(screen.getByText('Drag a variable in').getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByText('Press + to build a new variable')).toBeNull();
    const add = screen.getByRole('button', { name: 'Add lwage to the equation' });
    await act(async () => {
      add.click();
      await Promise.resolve();
    });
    expect(saved).toEqual([{ explanations: 'concise', tipsDone: ['press-plus', 'drag-variable'], updateDismissed: null, sidebarWidth: 272, projectViews: {} }]);
    expect(screen.queryByText('Drag a variable in')).toBeNull();
    await act(async () => {
      add.click();
      await Promise.resolve();
    });
    expect(saved).toHaveLength(1);
  });
});
