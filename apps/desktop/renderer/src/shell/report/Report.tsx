// Report (5.10): this estimand's report, opening with the project's context, with its expand view at full precision and
// its exports: the report as one HTML file and the Python script.
import { estimandStep } from '@ceteris/contracts';
import { Popover } from '@base-ui/react/popover';
import { useEffect, useState } from 'react';
import { actions, engine, useSession, type Session } from '../../state';
import { Button, IconButton } from '../../ui/buttons';
import { Card, DecisionBar, Skeleton, StepBody } from '../../ui/card';
import { attempt } from '../../ui/failure';
import { ExpandView } from '../../ui/overlays';
import { fileName, reportFile } from './file';
import { loadReport, type ReportData } from './load';
import { ReportBody } from './ReportBody';
import './report.css';

/** Saves the report of the given estimands as HTML where the user picks; the path, or null when cancelled. */
export function saveReport(data: ReportData, title: string): Promise<string | null> {
  const content = reportFile(title, data.version, (precision) => <ReportBody data={data} precision={precision} />);
  return window.ceteris.invoke('file:save', { name: fileName(title, 'html'), kind: 'html', content });
}

/** The project's menu: every estimand in one report, with the datasets and every model (5.10). */
export async function exportProjectReport(session: Session): Promise<void> {
  const { project, log } = session;
  const data = await loadReport(project, log, project.threads.map((t) => t.id));
  await saveReport(data, project.name);
}

export function Report({ threadId }: { threadId: string }) {
  const session = useSession();
  const [data, setData] = useState<ReportData | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const thread = session?.project.threads.find((t) => t.id === threadId);

  // Read again whenever the project or its log changes; the report on screen stays while it reloads.
  useEffect(() => {
    if (!session || !thread) return;
    let live = true;
    loadReport(session.project, session.log, [threadId]).then((next) => {
      if (live) setData(next);
    }, actions.fail);
    return () => {
      live = false;
    };
  }, [session?.project, session?.log.length, threadId]);

  if (!session || !thread) return null;
  const question = thread.estimand.text || 'Report';
  const back = estimandStep.options.slice(0, estimandStep.options.indexOf('report')).findLast((s) => thread.reached.includes(s)) ?? 'estimand';
  const ready = data?.estimands[0]?.thread.id === threadId ? data : null;

  const save = (job: Promise<string | null>) => {
    attempt(
      job.then((path) => {
        if (path) setSaved(path);
      }),
    );
  };

  return (
    <>
      <StepBody className="rep-body">
        <Card
          className="rep-card"
          title={
            <>
              <span className="nm">{question}</span> <span className="muted small rep-sub">Report · Ceteris {ready?.version ?? ''}</span>
            </>
          }
          onExpand={
            ready
              ? () => {
                  setExpanded(true);
                }
              : undefined
          }
        >
          {ready ? (
            <div className="rep-scroll">
              <ReportBody data={ready} precision="display" />
            </div>
          ) : (
            <div className="rep-loading" aria-label="Loading the report">
              {[60, 85, 75, 90, 50].map((w) => (
                <Skeleton key={w} width={`${String(w)}%`} height={14} />
              ))}
            </div>
          )}
        </Card>
      </StepBody>
      <DecisionBar
        back={
          <Button
            onClick={() => {
              actions.navigate({ screen: 'estimand', threadId, step: back });
            }}
          >
            Back
          </Button>
        }
        note={
          <span className="muted small" role="status">
            {saved ? `Saved to ${saved}` : 'Exports include every model, looked at or not'}
          </span>
        }
      >
        <Button
          icon="file"
          onClick={() => {
            save(engine.request('exportPython', { project: session.project }).then(({ script }) => window.ceteris.invoke('file:save', { name: 'analysis.py', kind: 'python', content: script })));
          }}
        >
          Python script
        </Button>
        <Popover.Root>
          <Popover.Trigger render={<Button variant="primary" icon="down" disabled={!ready} />}>Export HTML</Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner side="top" align="end" sideOffset={8} className="menu-positioner">
              <Popover.Popup className="menu rep-export">
                <div className="rep-export-head">
                  <Popover.Title className="rep-export-title">Export HTML</Popover.Title>
                  <Popover.Close render={<IconButton icon="x" label="Close" size="sm" />} />
                </div>
                <Popover.Description className="small">
                  Opens in any browser and prints to PDF. Values show 4 significant figures, as here; the file has its own Full precision switch at its top.
                </Popover.Description>
                <Popover.Close
                  render={
                    <Button
                      variant="primary"
                      icon="down"
                      className="rep-export-save"
                      onClick={() => {
                        if (ready) save(saveReport(ready, question));
                      }}
                    />
                  }
                >
                  Save the file
                </Popover.Close>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      </DecisionBar>
      {ready && (
        <ExpandView open={expanded} onOpenChange={setExpanded} title={`${question} · Report`}>
          <ReportBody data={ready} precision="full" />
        </ExpandView>
      )}
    </>
  );
}
