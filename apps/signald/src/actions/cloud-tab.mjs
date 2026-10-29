// Runs inside the Windows Terminal tab a cloud launch opens (#22). `claude --cloud` needs a
// terminal (#21 §6), and Windows Terminal is no way to pass it a prompt: it drops double quotes
// and a newline or a `;` in an argument loses the tab (measured 2026-10-28). So signald writes
// the prompt to a file, and this reads it and starts claude with an argument array, no shell.
//
//   node cloud-tab.mjs <prompt file> <debug file>
import { readFileSync, rmSync } from 'node:fs';
import process from 'node:process';
import { execa } from 'execa';

const [promptFile, debugFile] = process.argv.slice(2);
const prompt = readFileSync(promptFile, 'utf8');
rmSync(promptFile, { force: true });
const bin = process.env.SIGNAL_CLAUDE_BIN ?? 'claude';
const { exitCode } = await execa(bin, ['--cloud', prompt, '--debug-file', debugFile], {
  stdio: 'inherit',
  shell: false,
  reject: false,
});
// Non-zero keeps the tab open (Windows Terminal closes a tab that exits 0), so the reason stays
// on screen.
process.exitCode = exitCode ?? 1;
