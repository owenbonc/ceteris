// The update notice (SPEC §6): a newer release is named once, quietly, with a link to its page; nothing while the check
// answers null or fails, so nothing ever mentions an update offline.
import type { ChannelOutput } from '@ceteris/contracts';
import { useEffect, useState } from 'react';
import { actions, useUpdateDismissed } from '../state';
import { attempt } from '../ui/failure';
import { Button } from '../ui/buttons';
import { Notice } from '../ui/card';

type Release = NonNullable<ChannelOutput<'app:checkUpdate'>>;

// One check per launch, shared by the notice and About.
let checked: Promise<Release | null> | null = null;

function useRelease(): Release | null {
  const [release, setRelease] = useState<Release | null>(null);
  useEffect(() => {
    let live = true;
    checked ??= window.ceteris.invoke('app:checkUpdate').catch(() => null);
    void checked.then((found) => {
      if (live) setRelease(found);
    });
    return () => {
      live = false;
    };
  }, []);
  return release;
}

function SeeWhatsNew({ release }: { release: Release }) {
  return (
    <Button variant="quiet" trailingIcon="arrowr" onClick={() => { attempt(window.ceteris.invoke('app:openUpdate', { url: release.url })); }}>
      See what’s new
    </Button>
  );
}

/** Above the step while a release newer than this one exists and hasn't been dismissed; Dismiss keeps it away for good. */
export function UpdateNotice() {
  const release = useRelease();
  const dismissed = useUpdateDismissed();
  if (!release || dismissed === undefined || dismissed === release.version) return null;
  return (
    <Notice
      tone="info"
      actions={
        <>
          <SeeWhatsNew release={release} />
          <Button variant="quiet" onClick={() => { attempt(actions.setSettings({ updateDismissed: release.version })); }}>
            Dismiss
          </Button>
        </>
      }
    >
      Ceteris {release.version} is available
    </Notice>
  );
}

/** About's line under the version, shown while a newer release exists, dismissed or not. */
export function UpdateLine() {
  const release = useRelease();
  if (!release) return null;
  return (
    <div className="update-line">
      Ceteris {release.version} is available <SeeWhatsNew release={release} />
    </div>
  );
}
