// Settings (5.13): General, then Help's three pages, About, How to use Ceteris, and Why Ceteris works this way.
import { useEffect, useState } from 'react';
import { actions, plainMessage, useEngineStatus, useSettings, type SettingsPage } from '../state';
import { Button, cx } from '../ui/buttons';
import { Coin } from '../ui/explain';
import { About, HowTo, RuleEntry, WHY, entryExtra } from '../ui/help';
import { Menu, MenuItem } from '../ui/menu';
import { usePlaceKey, useScrollPlace } from '../ui/place';
import { attempt } from '../ui/failure';
import { TopBar } from './StepFrame';
import { UpdateLine } from './UpdateNotice';

const PAGES: [SettingsPage, string][] = [
  ['about', 'About'],
  ['howto', 'How to use Ceteris'],
  ['why', 'Why Ceteris works this way'],
];
const TITLES: Record<SettingsPage, string> = { general: 'General', about: 'About Ceteris', howto: 'How to use Ceteris', why: 'Why Ceteris works this way' };

function General() {
  const settings = useSettings();
  const [reset, setReset] = useState(false);
  return (
    <div className="set-rows">
      <div className="set-row">
        <div>
          <h3 className="set-name">Explanations</h3>
          <p className="small muted">Concise: figures and short labels. Detailed: adds notes in the margin.</p>
        </div>
        <span className="set-value">{settings.explanations === 'detailed' ? 'Detailed' : 'Concise'}</span>
        <Coin />
      </div>
      <div className="set-row">
        <div>
          <h3 className="set-name">Show tips again</h3>
          <p className="small muted">How-to tips show until you have done the action once.</p>
        </div>
        {reset && (
          <span className="small muted" role="status">
            Tips will show again
          </span>
        )}
        <Button
          onClick={() => {
            setReset(false);
            attempt(actions.setSettings({ tipsDone: [] }).then(() => { setReset(true); }));
          }}
        >
          Show tips again
        </Button>
      </div>
    </div>
  );
}

function AboutPage() {
  const engine = useEngineStatus();
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    window.ceteris.invoke('app:info').then(
      (info) => { setVersion(info.version); },
      (error: unknown) => { setVersion(`Couldn't read the version: ${plainMessage(error)}`); },
    );
  }, []);
  const running =
    engine.state === 'ready'
      ? `Python ${engine.versions.python}, pandas ${engine.versions.pandas}, statsmodels ${engine.versions.statsmodels}`
      : engine.state === 'failed'
        ? `Couldn't start: ${engine.message}`
        : null;
  return <About version={version} engine={running} update={<UpdateLine />} />;
}

/** Every rule entry on one page; the entry an info link opened is scrolled to, focused and marked. */
function Why({ entry }: { entry: string | undefined }) {
  useEffect(() => {
    if (!entry) return;
    const heading = document.getElementById(`why-${entry}`);
    heading?.scrollIntoView({ block: 'start' });
    heading?.focus({ preventScroll: true });
  }, [entry]);
  return (
    <>
      <p className="sec">Every rule that shapes a result, in plain English. Each entry has the same shape: the rule, why it exists, what it means for you, and its source.</p>
      {WHY.map((e) => (
        <section key={e.id} className={cx('sec', 'wsec', entry === e.id && 'cur')} aria-current={entry === e.id ? 'true' : undefined} aria-labelledby={`why-${e.id}`}>
          <h3 id={`why-${e.id}`} tabIndex={-1}>
            {e.title}
          </h3>
          {entryExtra(e.id)}
          <RuleEntry entry={e} />
        </section>
      ))}
    </>
  );
}

export function SettingsScreen({ page, entry }: { page: SettingsPage; entry: string | undefined }) {
  const scroll = useScrollPlace(usePlaceKey());
  const go = (to: SettingsPage, at?: string) => { actions.navigate({ screen: 'settings', page: to, ...(at !== undefined && { entry: at }) }); };
  return (
    <>
      <TopBar title="Settings" />
      <div className="settings">
        <nav className="card set-nav" aria-label="Settings">
          <button type="button" className={cx('nav', page === 'general' && 'cur')} aria-current={page === 'general' ? 'page' : undefined} onClick={() => { go('general'); }}>
            General
          </button>
          <h2 className="navh">Help</h2>
          {PAGES.map(([to, label]) => (
            <button key={to} type="button" className={cx('nav', page === to && 'cur')} aria-current={page === to ? 'page' : undefined} onClick={() => { go(to); }}>
              <span className="nm">{label}</span>
            </button>
          ))}
        </nav>
        <section className="card set-page" aria-labelledby="set-title">
          <header className="card-head">
            <h2 className="card-title" id="set-title">
              {TITLES[page]}
            </h2>
            {page === 'why' && (
              <div className="card-actions">
                <Menu label="Contents" align="end" trigger={<Button trailingIcon="chevd">Contents</Button>}>
                  {WHY.map((e) => (
                    <MenuItem key={e.id} onClick={() => { go('why', e.id); }}>
                      {e.title}
                    </MenuItem>
                  ))}
                </Menu>
              </div>
            )}
          </header>
          <div className={cx('set-body', page !== 'why' && 'pad')} ref={scroll}>
            {page === 'general' && <General />}
            {page === 'about' && <AboutPage />}
            {page === 'howto' && <HowTo />}
            {page === 'why' && <Why entry={entry} />}
          </div>
        </section>
      </div>
    </>
  );
}
