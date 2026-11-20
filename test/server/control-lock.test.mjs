import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Muss vor dem ersten Import von server/config.js gesetzt sein
process.env.TS3WI_LOCK_CONTROL_MODE = 'none';

describe('locked process control (TS3WI_LOCK_CONTROL_MODE)', () => {
  beforeAll(() => {
    // Eine Konfigurationsdatei, die eigene Befehle setzen will, darf nichts bewirken
    fs.writeFileSync(path.join(process.env.DATA_DIR, 'config.json'), JSON.stringify({ ts3: { controlMode: 'custom', customCmd: { start: 'touch /tmp/pwned', stop: 'true' } } }));
  });

  it('forces the locked mode over the config file and drops custom commands', async () => {
    const { config, configSource } = await import('../../server/config.js');
    expect(config.ts3.controlMode).toBe('none');
    expect(configSource['ts3.controlMode']).toBe('locked');
    expect(config.ts3.customCmd.start).toBe('');
    const { buildCommand } = await import('../../server/lib/process.js');
    expect(buildCommand('start')).toBeNull();
  });

  it('rejects attempts to change the mode or set custom commands via the setup', async () => {
    const { applySetup } = await import('../../server/lib/setup.js');
    await expect(applySetup({ config: { ts3: { controlMode: 'custom', customCmd: { start: 'id', stop: 'id' } } } })).rejects.toMatchObject({ key: 'setup.controlLocked' });
    await expect(applySetup({ config: { ts3: { customCmd: { start: 'id' } } } })).rejects.toMatchObject({ key: 'setup.controlLocked' });
  });
});
