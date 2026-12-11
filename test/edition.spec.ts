import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { Test } from '@nestjs/testing';
import { AppModule, PG_POOL, REDIS } from '../src/app.module';
import { ENV } from '../src/config/env';
import { DB } from '../src/db/types';
import { EnvEditionGate } from '../src/edition/edition-gate';
import { enterpriseEntry, loadEdition } from '../src/edition/load-edition';
import { BASE_TEST_ENV } from './api-harness';
import { createTestDb } from './helpers';

// The open-core split (docs/adr/0018). These tests run in both builds: with
// ee/ in the tree and with it deleted.

const ROOT = path.resolve(__dirname, '..');

describe('the edition gate', () => {
  it('is Enterprise only for RISKBOUND_EE=1', () => {
    expect(new EnvEditionGate({ RISKBOUND_EE: '1' }).decide().enterprise).toBe(true);
    for (const value of [undefined, '', '0', 'true', 'yes', ' 1']) {
      expect(
        new EnvEditionGate({ RISKBOUND_EE: value }).decide(),
        String(value),
      ).toMatchObject({ enterprise: false });
    }
  });
});

describe('loading the edition', () => {
  it('is Community, and loads nothing, when the gate says so', async () => {
    const gate = new EnvEditionGate({});
    expect(await loadEdition(gate, '/no/such/ee/index.js')).toBeNull();
  });

  it('refuses to start when Enterprise is on but ee/ is not in the build', async () => {
    const gate = new EnvEditionGate({ RISKBOUND_EE: '1' });
    await expect(loadEdition(gate, null)).rejects.toThrow(/no ee\/ folder/);
    expect(enterpriseEntry(path.join(ROOT, 'no-such-folder'))).toBeNull();
  });

  it.skipIf(!enterpriseEntry())(
    'loads ee/ when it is in the tree and the gate allows it',
    async () => {
      const edition = await loadEdition(new EnvEditionGate({ RISKBOUND_EE: '1' }));
      expect(edition?.features).toEqual([
        'sso',
        'kms_signing',
        'evidence_sealing',
        'insure',
      ]);
    },
  );
});

describe('Community fails closed on Enterprise config', () => {
  async function boot(env: Partial<typeof BASE_TEST_ENV>) {
    const db = await createTestDb();
    return Test.createTestingModule({ imports: [AppModule.register(null)] })
      .overrideProvider(ENV)
      .useValue({ ...BASE_TEST_ENV, ...env })
      .overrideProvider(PG_POOL)
      .useValue({ end: async () => undefined })
      .overrideProvider(DB)
      .useValue(db)
      .overrideProvider(REDIS)
      .useValue(null)
      .compile();
  }

  it('does not start with sealing turned on', async () => {
    await expect(boot({ EVIDENCE_SEALER: 'local' })).rejects.toThrow(
      /EVIDENCE_SEALER=local needs Riskbound Enterprise/,
    );
    await expect(
      boot({ EVIDENCE_SEALER: 's3', EVIDENCE_BUCKET: 'evidence' }),
    ).rejects.toThrow(/EVIDENCE_SEALER=s3 needs Riskbound Enterprise/);
  });

  it('does not start with the KMS signer', async () => {
    await expect(
      boot({ EVIDENCE_SIGNER: 'kms', EVIDENCE_KMS_KEY_ID: 'alias/riskbound-evidence' }),
    ).rejects.toThrow(/EVIDENCE_SIGNER=kms needs Riskbound Enterprise/);
  });

  it('starts with the defaults', async () => {
    const app = await boot({});
    await app.close();
  });
});

// Every .ts file under a folder, skipping dependencies and builds.
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (['node_modules', 'dist', '.next'].includes(name)) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx|mts)$/.test(name)) out.push(full);
  }
  return out;
}

// The code of a file without its comments, so a comment may name ee/.
function code(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('the boundary between Community and ee/', () => {
  const community = [
    'src',
    'test',
    'scripts',
    'dashboard/app',
    'dashboard/components',
    'dashboard/lib',
  ]
    .map((d) => path.join(ROOT, d))
    .flatMap(sourceFiles)
    // Copies of ee/dashboard made at build time (dashboard/scripts/ee-overlay.mjs).
    .filter((f) => !/[/\\](\(ee\)|ee)[/\\]/.test(path.relative(ROOT, f)));

  it('has no import from ee/ outside ee/', () => {
    const offenders = community.filter((f) =>
      /(from\s+|import\s*\(\s*|require\s*\(\s*)['"][^'"]*\bee\/(src|test|scripts|dashboard)\b/.test(
        code(f),
      ),
    );
    expect(offenders.map((f) => path.relative(ROOT, f))).toEqual([]);
  });

  it('never queries the Enterprise tables from Community code', () => {
    // test/ is left out: test/rls.spec.ts writes these tables with plain
    // SQL to check that row-level security covers them.
    const names =
      /\b(sso_settings|user_sessions|evidence_seals|evidence_seal_status|riskbound_find_user_session|riskbound_find_sso_login|ssoSettings|userSessions|evidenceSeals|evidenceSealStatus|insure_covers|insure_claims|insureCovers|insureClaims)\b/;
    const offenders = community
      .filter((f) => !path.relative(ROOT, f).startsWith(`test${path.sep}`))
      .filter((f) => names.test(code(f)));
    expect(offenders.map((f) => path.relative(ROOT, f))).toEqual([]);
  });
});
