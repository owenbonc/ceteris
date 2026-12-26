import type { Project, Run } from '@ceteris/contracts';
import { runName } from '@ceteris/project';
import { Sentence, isolated } from '../../../ui/name';
import { namesOf } from './robustness';
import './shared.css';

export function RunName({ project, run }: { project: Project; run: Run }) {
  const number = project.runs.filter((r) => r.threadId === run.threadId).indexOf(run) + 1;
  const [name, names] = [runName(project, run), namesOf(project)];
  return (
    <span className="res-run muted nm" title={isolated(`Run ${String(number)}: ${name}`, names)}>
      Run {number}: <Sentence text={name} names={names} />
    </span>
  );
}
