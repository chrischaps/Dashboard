import { describe, expect, it } from 'vitest';
import example from '../../../skills/request-work/examples/pin-projects.json' with { type: 'json' };
import {
  asRequestProposal,
  checkProposal,
  epicBody,
  filingOrder,
  presentedLine,
  ticketBody,
  ticketLabels,
  type RequestProposal,
} from './request-work.ts';

// The worked example in skills/request-work/examples: a new epic and three tickets, c after b
// after a. Each test changes a copy.
const TRAIL = { vault: '~/Notes', presentations: '~/OneDrive/Documents/Presentations' };

const good = () => JSON.parse(JSON.stringify(example)) as RequestProposal;

describe('checkProposal', () => {
  it('passes the worked example', () => {
    expect(asRequestProposal(good())).not.toBeNull();
    expect(checkProposal(good())).toEqual([]);
  });

  it('finds a dependency cycle and names it', () => {
    const p = good();
    p.tickets[0]!.dependsOn = ['c'];
    expect(checkProposal(p)).toEqual(['tickets: dependency cycle a → c → a']);
  });

  it('refuses a key no ticket has, and a ticket that waits on itself', () => {
    const p = good();
    p.tickets[1]!.dependsOn = ['a', 'z'];
    p.tickets[2]!.dependsOn = ['c'];
    expect(checkProposal(p)).toEqual([
      'tickets[1].dependsOn: no ticket has the key z',
      'tickets[2].dependsOn: c depends on itself',
    ]);
  });

  it('takes existing issues as dependencies without looking for them', () => {
    const p = good();
    p.tickets[0]!.dependsOn = ['#98'];
    expect(checkProposal(p)).toEqual([]);
  });

  it('refuses a duplicate key, a stray image and a label the fields own', () => {
    const p = good();
    p.tickets[2]!.key = 'b';
    p.tickets[2]!.dependsOn = ['a'];
    p.tickets[0]!.images = ['img-nowhere'];
    p.tickets[0]!.labels = ['daemon', 'impact:high'];
    expect(checkProposal(p)).toEqual([
      "tickets[2].key: b is also tickets[1]'s",
      "tickets[0].images: img-nowhere is not one of the request's images",
      'tickets[0].labels: impact:high comes from the fields, not labels',
    ]);
  });
});

describe('filingOrder', () => {
  it('files each ticket after what it waits on', () => {
    const p = good();
    p.tickets.reverse();
    expect(filingOrder(p)).toEqual(['a', 'b', 'c']);
  });
});

describe('ticketLabels', () => {
  it('adds kind, impact, complexity and requested to the area labels', () => {
    const [, b] = good().tickets;
    expect(ticketLabels(b!)).toEqual([
      'ui',
      'enhancement',
      'impact:high',
      'complexity:medium',
      'requested',
    ]);
  });

  it('puts a milestone label on the ticket, but not an epic number', () => {
    const [a] = good().tickets;
    expect(ticketLabels(a!, { existing: 'm8-request-work' })).toContain('m8-request-work');
    expect(ticketLabels(a!, { existing: '#101' })).not.toContain('#101');
  });
});

describe('ticketBody', () => {
  it("renders #101's shape, with numbers for what's filed", () => {
    const p = good();
    const body = ticketBody(p, p.tickets[1]!, {
      numbers: { a: 120 },
      epic: '#119',
      trail: TRAIL,
      imageMarkdown: { 'img-field-1': '![The Field at 1366×768](https://example.test/f.png)' },
    });
    expect(body).toBe(
      [
        'The pane Chris pinned should sit in the front row at full size, however long it has been quiet.',
        '',
        '![The Field at 1366×768](https://example.test/f.png)',
        '',
        '### Scope',
        '- Pinned panes skip the recency set-back and sort first',
        "- A pin toggle on the pane's menu, and `P` on a focused pane",
        '',
        '### Done when',
        '- [ ] A pinned project untouched for a month sits in the front row at full size',
        '- [ ] Reduced motion still moves it without animation',
        '- [ ] The change is presented (a page saved to OneDrive that shows it) and a Vault note is written',
        '',
        '### Depends on',
        '#120.',
        '',
        '### Related',
        'Part of #119. Blocks "Pinned projects first in the phone list".',
        '',
        '### Risks',
        '| Risk | Likelihood | Mitigation |',
        '|---|---|---|',
        '| Too many pins flatten the Field back into a list | medium | Cap the front band at three; a fourth pin asks which to drop |',
        '',
        '### Sizing',
        "**Impact: high.** Every morning glance starts from the Field. **Complexity: medium.** The layout's sizing has to treat pins as a separate band.",
        '',
        '---',
        '*Requested through Request Work:*',
        "> Let me pin a project so it stays at the front of the Field even when it's quiet.",
        '> On my phone the pinned ones should come first in the list too.',
        '',
      ].join('\n'),
    );
  });

  it("says Nothing when it waits on nothing, leaves out Risks when there are none, and doesn't repeat the presented line", () => {
    const p = good();
    const a = p.tickets[0]!;
    a.doneWhen.push('Presented, and a Vault note written');
    const body = ticketBody(p, a, { numbers: { b: 121, c: 122 }, trail: TRAIL });
    expect(body).toContain('### Depends on\nNothing.\n\n### Related\nBlocks #121, #122.');
    expect(body).not.toContain('### Risks');
    expect(body).not.toContain(presentedLine(TRAIL));
  });

  it('asks only for what this machine keeps, and names no folder of its own', () => {
    const line = (vault: string | null, presentations: string | null) =>
      presentedLine({ vault, presentations });
    expect(line(null, null)).toBeNull();
    expect(line('~/Notes', null)).toBe('A Vault note is written');
    expect(line(null, '/home/me/Presentations')).toBe(
      'The change is presented (a saved page that shows it)',
    );
    const p = good();
    const none = ticketBody(p, p.tickets[1]!, { trail: { vault: null, presentations: null } });
    expect(none).not.toMatch(/presented|Vault/);
    expect(ticketBody(p, p.tickets[1]!)).toBe(none);
    const notes = ticketBody(p, p.tickets[1]!, {
      trail: { vault: '~/Notes', presentations: null },
    });
    expect(notes).toContain('- [ ] A Vault note is written\n');
  });

  it('keeps a table cell on one line and its pipes escaped', () => {
    const p = good();
    const b = p.tickets[1]!;
    b.risks[0]!.risk = 'A | B\nC';
    expect(ticketBody(p, b)).toContain('| A \\| B C | medium |');
  });
});

describe('epicBody', () => {
  it('lists the tickets as #101 does, lettered, with what each waits on', () => {
    const body = epicBody(good(), { numbers: { a: 120, b: 121, c: 122 } });
    expect(body).toContain('| A | #120 Store a pin per project | medium | low | none |');
    expect(body).toContain(
      '| C | #122 Pinned projects first in the phone list | medium | low | A, B |',
    );
    expect(body.startsWith('The Field sets quiet projects back')).toBe(true);
  });
});
