import { create } from 'zustand';
import {
  SETUP_PATH,
  type SetupBody,
  type SetupError,
  type SetupField,
  type SetupStatus,
} from '@signal/shared';
import { signalFetch } from '../../token';
import { onLoopback } from '../devices/devices';
import type { CommandSource } from '../seams';

// Setting Signal up: this machine's folders, chosen on screen rather than in a JSON file. The
// status is read once at the start, because two other places ask it a question: the launch form
// (is there anywhere to leave a note or a presentation?) and the Vault tab (is there a Vault?).

interface SetupStore {
  status: SetupStatus | null;
  open: boolean;
  setOpen(open: boolean): void;
  load(): Promise<void>;
  /** Saves what's given; the field and the words when signald refuses, or null. */
  save(body: SetupBody): Promise<SetupError | null>;
}

export const useSetup = create<SetupStore>((set) => ({
  status: null,
  open: false,
  setOpen: (open) => set({ open }),
  load: async () => {
    try {
      const res = await signalFetch(SETUP_PATH);
      if (res.ok) set({ status: (await res.json()) as SetupStatus });
    } catch {
      // The line is down: the Field says so, and this is read again when it matters.
    }
  },
  save: async (body) => {
    try {
      const res = await signalFetch(SETUP_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => null)) as SetupStatus | SetupError | null;
      if (!res.ok || !json || 'error' in json)
        return json && 'error' in json ? json : { error: `signald answered ${res.status}` };
      set({ status: json });
      return null;
    } catch (err) {
      return { error: (err as Error).message };
    }
  },
}));

export type { SetupField };

/**
 * What the launch form's toggle asks for, by the folders this machine keeps: "Vault note +
 * presentation", either alone, or null when there's nowhere to put one and nothing to ask.
 */
export function leavesBehind(status: SetupStatus | null): string | null {
  const kinds = [status?.vault && 'Vault note', status?.presentations && 'presentation'];
  return kinds.filter(Boolean).join(' + ') || null;
}

export const setupCommands: CommandSource = () =>
  onLoopback()
    ? [
        {
          id: 'setup:open',
          label: 'Set up Signal',
          group: 'go',
          hint: 'where your repos live · notes and presentations · what Signal needs installed',
          keywords: ['settings', 'config', 'roots', 'folders', 'vault', 'preferences', 'options'],
          run: () => useSetup.getState().setOpen(true),
        },
      ]
    : [];
