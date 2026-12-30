// Report (5.10): this estimand's report, opening with the project's context, with its expand view at full precision and
// its own exports: the report as one HTML file and the Python script.
import { estimandStep } from '@ceteris/contracts';
import { useEffect, useState } from 'react';
import { actions, useSession } from '../../state';
import { Button } from '../../ui/buttons';
import { Card, DecisionBar, Skeleton, StepBody } from '../../ui/card';
import { attempt } from '../../ui/failure';
import { ExpandView } from '../../ui/overlays';
import { exportAs, saveReport } from './exports';
import { loadReport, type ReportData } from './load';
import { ReportBody } from './ReportBody';
import { stackedTables } from './stack';
import './report.css';
import './stack.css';

export function Report({ threadId }: { threadId: string }) {
  const session = useSession();
  const [data, setData] = useState<ReportData | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const thread = session?.project.threads.find((t) => t.id === threadId);

  useEffect(() => {
    if (!session || !thread) return;
    let live = true;
    loadReport(session.project, session.log, [threadId]).then((next) => {
      if (live) setData(next);
    }, (error: unknown) => {
      if (live) actions.fail(error);
    });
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
          name="Report"
          title={
            <>
              {question} <span className="title-more muted small">Report · Ceteris {ready?.version ?? ''}</span>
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
            save(exportAs('python', session, threadId));
          }}
        >
          Python script
        </Button>
        <Button
          variant="primary"
          icon="down"
          off={ready ? null : 'Once the report shows'}
          onClick={() => {
            if (ready) save(saveReport(ready, question));
          }}
        >
          Export HTML
        </Button>
      </DecisionBar>
      {ready && (
        <ExpandView open={expanded} onOpenChange={setExpanded} title={`${question} · Report`}>
          <div ref={stackedTables}>
            <ReportBody data={ready} precision="full" />
          </div>
        </ExpandView>
      )}
    </>
  );
}
