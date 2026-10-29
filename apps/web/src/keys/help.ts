import { create } from 'zustand';

// Whether the keys overlay (#30) is up. Its own file, so the command bar's "show keys"
// command and the shell's button open it without importing the overlay.

interface HelpStore {
  open: boolean;
  setOpen(open: boolean): void;
}

export const useKeysHelp = create<HelpStore>()((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export const openKeysHelp = (): void => useKeysHelp.getState().setOpen(true);
