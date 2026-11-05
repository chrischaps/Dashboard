import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DevicesStatus } from '@signal/shared';
import { onLoopback } from './devices';
import { DevicesBody, formatLeft } from './DevicesPanel';
import { qrPath } from './qr';

const noop = () => {};
const status = (over: Partial<DevicesStatus> = {}): DevicesStatus => ({
  hosts: ['msi.example.ts.net'],
  remotePort: 4318,
  devices: [],
  ...over,
});
const body = (s: DevicesStatus, pairing: { url: string; expiresAt: string } | null = null) =>
  renderToStaticMarkup(
    <DevicesBody
      status={s}
      pairing={pairing}
      justPaired={null}
      onPair={noop}
      onRevoke={noop}
      onExpired={noop}
    />,
  );

describe('the Devices panel (#247)', () => {
  it('shows the steps, with the real port, on a machine that has no tailnet name yet', () => {
    const html = body(status({ hosts: [], remotePort: 4400 }));
    expect(html).toContain('remoteHosts');
    expect(html).toContain('tailscale serve --bg 4400');
    expect(html).not.toContain('Show a code');
  });

  it('offers a code once it has one, and lists devices with a way to revoke each', () => {
    const html = body(
      status({
        devices: [
          {
            id: 'a',
            name: 'Pixel',
            pairedAt: '2026-11-04T10:00:00.000Z',
            lastSeenAt: '2026-11-04T11:30:00.000Z',
          },
        ],
      }),
    );
    expect(html).toContain('Show a code');
    expect(html).toContain('Pixel');
    expect(html).toContain('seen 2026-11-04 11:30 UTC');
    expect(html).toContain('aria-label="Revoke Pixel"');
  });

  it('draws the code on white, with a quiet zone, while pairing', () => {
    const html = body(status(), {
      url: 'https://msi.example.ts.net/pair#abc',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(html).toContain('devices-qr');
    expect(html).toContain('fill="#fff"');
    expect(html).not.toContain('Show a code');
  });

  it('is offered on loopback and not on the remote listener, which refuses it', () => {
    expect(onLoopback('http:')).toBe(true);
    expect(onLoopback('https:')).toBe(false);
  });

  it('counts down in minutes and seconds', () => {
    expect(formatLeft(299)).toBe('4:59');
    expect(formatLeft(5)).toBe('0:05');
    expect(formatLeft(-3)).toBe('0:00');
  });
});

describe('qrPath', () => {
  it('makes a square code with its finger pattern, big enough for a full pairing URL', () => {
    const url = `https://machine-name.tail0000.ts.net/pair#${'x'.repeat(43)}`;
    const { size, d } = qrPath(url);
    expect(size).toBeGreaterThanOrEqual(33);
    // The top-left finger pattern's corner is dark on every QR code.
    expect(d.startsWith('M0 0h1v1h-1z')).toBe(true);
  });
});
