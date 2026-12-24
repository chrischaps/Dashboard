import { useEffect } from 'react';
import { Link, Outlet } from 'react-router';
import { ALERTS_PAGE_PATH } from '@signal/shared';
import { LaunchSlot } from './actions/seams';
import { CommandBar, openCommandBar } from './command/CommandBar';
import { SkillRunSlot } from './actions/runs/SkillRunSlot';
import { RequestSlot } from './actions/request/RequestPane';
import { connectEvents } from './store/connect';
import { reportToTray } from './desktop/tray';
import { openKeysHelp } from './keys/help';
import { HelpOverlay } from './keys/HelpOverlay';
import { HideToastSlot } from './actions/hide/HideToast';
import { DevicesSlot } from './actions/devices/DevicesPanel';
import { SetupSlot } from './actions/setup/SetupPanel';
import { LinkNotice } from './ui/LinkNotice';
import { PhoneDock } from './ui/PhoneDock';
import { onLoopback } from './actions/devices/devices';
import { MachineBar } from './machine/MachineBar';

export function Shell() {
  // One live line to signald for the whole app; every screen reads the store.
  useEffect(() => connectEvents(), []);
  // #32: inside the desktop shell, keep its tray icon's counts current. A no-op in a browser.
  useEffect(() => reportToTray(), []);

  return (
    <div className="shell">
      <header className="shell-bar">
        <Link to="/" className="wordmark">
          SIGNAL
        </Link>
        {/* #248: which Signal this is, and one tap to the other machine's. */}
        <MachineBar />
        <button type="button" className="cmdbar-open" onClick={openCommandBar}>
          go anywhere <kbd>ctrl k</kbd>
        </button>
        <button type="button" className="cmdbar-open shell-keys" onClick={openKeysHelp}>
          keys <kbd>?</kbd>
        </button>
        {/* #250: a phone has no Ctrl K to find its alerts with. The desktop's bar doesn't change. */}
        {!onLoopback() && (
          <Link to={ALERTS_PAGE_PATH} className="cmdbar-open shell-alerts">
            alerts
          </Link>
        )}
      </header>
      <main className="shell-main">
        <Outlet />
      </main>
      {/* M4 (#24): the launch form over everything, while a request is open (#22 fills it). */}
      <LaunchSlot />
      {/* #25: the command bar, over everything, opened with Ctrl K. */}
      <CommandBar />
      {/* M4 (#26): a skill with a JSON result, run and drawn as its panel. */}
      <SkillRunSlot />
      {/* #107: Request Work, a request in a project, then its proposal. */}
      <RequestSlot />
      {/* #30: every key binding, the ones that work here lit; opened with ?. */}
      <HelpOverlay />
      {/* #154: a project hidden or brought back, with its undo. */}
      <HideToastSlot />
      {/* #247: pair a phone with this machine, list and revoke devices. */}
      <DevicesSlot />
      {/* This machine's folders and programs; an empty Field shows the same form in place. */}
      <SetupSlot />
      {/* #249: on a phone, the thumb bar, and which machine can't be reached when it can't. */}
      <PhoneDock />
      <LinkNotice />
    </div>
  );
}
