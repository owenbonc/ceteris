// The Export submenu (5.10): everything that leaves the app, in one place in the project's menu and the File menu.
import type { ExportKind } from '@ceteris/contracts';
import { plainName, threadOf, withPrintedTests } from '@ceteris/project';
import { actions, engine, type Session } from '../../state';
import { attempt } from '../../ui/failure';
import { MenuItem, MenuSeparator, SubMenu } from '../../ui/menu';
import { fileName, reportFile } from './file';
import { loadReport, type ReportData } from './load';
import { ReportBody } from './ReportBody';

/** The report as one HTML file, drawn from the masked views, so it holds hidden numbers only for runs looked at (rule 5). */
const reportHtml = (data: ReportData, title: string) =>
  reportFile(title, data.version, (precision) => <ReportBody data={data} precision={precision} />);

export const saveReport = (data: ReportData, title: string): Promise<string | null> =>
  window.ceteris.invoke('file:save', { name: fileName(title, 'html'), kind: 'html', content: reportHtml(data, title) });

const combined = (session: Session) => loadReport(session.project, session.log, session.project.threads.map((t) => t.id));

/** threadId: the estimand open, which "Report for this estimand" needs. The saved path, or null when nothing was saved. */
export async function exportAs(kind: ExportKind, session: Session, threadId: string | null): Promise<string | null> {
  const { project, log } = session;
  switch (kind) {
    case 'report':
      if (threadId === null) return null;
      return saveReport(await loadReport(project, log, [threadId]), threadOf(project, threadId).estimand.text || 'Report');
    case 'projectReport':
      return saveReport(await combined(session), project.name);
    case 'python': {
      const { script, helper } = await engine.request('exportPython', { project: withPrintedTests(project) });
      return window.ceteris.invoke('file:save', { name: `${plainName(project.name)}.py`, kind: 'python', content: script, helper });
    }
    case 'stata': {
      const { script } = await engine.request('exportStata', { project: withPrintedTests(project) });
      return window.ceteris.invoke('file:save', { name: `${plainName(project.name)}.do`, kind: 'stata', content: script });
    }
    case 'package':
      return actions.exportPackage(async (latest) => reportHtml(await combined(latest), latest.project.name));
  }
}

/** The project's Export submenu; threadId: the estimand open, if any. */
export function ExportMenu({ session, threadId }: { session: Session; threadId: string | null }) {
  const run = (kind: ExportKind) => () => {
    attempt(exportAs(kind, session, threadId));
  };
  const estimands = session.project.threads.length > 0;
  return (
    <SubMenu icon="down" label="Export">
      {threadId !== null && (
        <MenuItem icon="file" hint="This estimand’s report, as a web page that prints to PDF" onClick={run('report')}>
          Report for this estimand
        </MenuItem>
      )}
      <MenuItem icon="file" hint={estimands ? 'Every estimand in one report, with the datasets and every model' : 'Off until the project has an estimand'} disabled={!estimands} onClick={run('projectReport')}>
        Combined project report
      </MenuItem>
      <MenuItem icon="file" hint="Reruns every model with pandas and statsmodels, with ctrs_func.py saved beside it" onClick={run('python')}>
        Python script
      </MenuItem>
      <MenuItem icon="file" hint="Reruns every model in Stata 17 or later" onClick={run('stata')}>
        Stata do-file
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon="down" hint="One .zip: the combined report, both scripts, the data as loaded and the log" onClick={run('package')}>
        Replication package
      </MenuItem>
    </SubMenu>
  );
}
