import { create } from 'zustand';
import { ALERTS_PAGE_PATH } from '@signal/shared';
import type { CommandSource } from '../seams';

// Pairing a phone with this machine's Signal (#247). Devices are managed from the machine itself:
// signald refuses these routes on the remote listener, which is always HTTPS, and the loopback UI
// never is. So a phone isn't offered a panel it couldn't use.

export const onLoopback = (protocol: string | undefined = globalThis.location?.protocol): boolean =>
  protocol !== 'https:';

interface DevicesPanelStore {
  open: boolean;
  setOpen(open: boolean): void;
}

export const useDevicesPanel = create<DevicesPanelStore>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export const deviceCommands: CommandSource = () =>
  onLoopback()
    ? [
        {
          id: 'devices:pair',
          label: 'Pair a phone',
          group: 'go',
          hint: 'reach this machine over Tailscale · list and revoke devices',
          keywords: ['devices', 'phone', 'mobile', 'tailscale', 'qr', 'revoke', 'remote'],
          run: () => useDevicesPanel.getState().setOpen(true),
        },
      ]
    : [];

/** #250: what's waiting, and on a phone, its alerts. */
export const alertCommands: CommandSource = ({ navigate }) => [
  {
    id: 'alerts:open',
    label: 'Alerts',
    group: 'go',
    hint: onLoopback() ? 'what would tell a phone now' : "what's waiting · this phone's alerts",
    keywords: ['notifications', 'push', 'phone', 'waiting', 'needs you'],
    run: () => navigate(ALERTS_PAGE_PATH),
  },
];
