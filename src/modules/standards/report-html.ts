import type { ControlStatus } from './controls';
import type { EvidenceStatus, SignedPack } from './pack';
import type { Coverage } from './types';

// A standards pack as a document a person can read, print or save as a PDF
// from a browser, and hand to an auditor. See docs/adr/0013.
//
// It is one HTML file with its styles inside it: no scripts, no images, no
// fonts, nothing fetched. Every value from a tenant's records is escaped.
// It is a view of the signed pack, not a second source: the last section
// gives the pack's digest and signature, so a reader can check the numbers
// against the signed file.

const esc = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

const COVERAGE: Record<Coverage, string> = {
  full: 'Full',
  partial: 'Partial',
  none: 'Not covered',
};

const EVIDENCE: Record<EvidenceStatus, string> = {
  backed: 'Backed by records',
  partly_backed: 'Partly backed',
  no_activity: 'No activity',
  failing: 'A check is failing',
  not_applicable: 'Not applicable',
};

const CONTROL: Record<ControlStatus, string> = {
  in_use: 'In use',
  no_activity: 'No activity',
  off: 'Off',
  failing: 'Failing',
};

const tag = (label: string, kind: string) =>
  `<span class="tag tag-${esc(kind)}">${esc(label)}</span>`;

const figure = (value: number | string | boolean | null) =>
  value === null
    ? 'none'
    : typeof value === 'boolean'
      ? value
        ? 'yes'
        : 'no'
      : typeof value === 'number'
        ? value.toLocaleString('en-US')
        : value;

const STYLE = `
*{box-sizing:border-box}
html{font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;color:#16181d;background:#fff}
body{margin:0 auto;max-width:860px;padding:48px 32px 64px}
h1{font-size:28px;line-height:1.2;font-weight:600;margin:0 0 6px}
h2{font-size:18px;font-weight:600;margin:40px 0 12px;padding-bottom:6px;border-bottom:1px solid #d9dce3}
h3{font-size:15px;font-weight:600;margin:0}
p{margin:0 0 10px}
a{color:inherit}
.kicker{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#5b6170;margin:0 0 10px}
.meta{color:#5b6170;margin:0}
.note{border:1px solid #d9dce3;border-left:3px solid #16181d;padding:12px 14px;margin:24px 0;font-size:13.5px;background:#f7f8fa}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:14px 0}
.stat{border:1px solid #d9dce3;padding:10px 12px}
.stat b{display:block;font-size:22px;font-weight:600;line-height:1.2}
.stat span{font-size:12px;color:#5b6170}
table{width:100%;border-collapse:collapse;font-size:13.5px}
th,td{text-align:left;vertical-align:top;padding:7px 10px 7px 0;border-bottom:1px solid #e6e8ee}
th{font-size:12px;font-weight:600;color:#5b6170}
.item,.control{padding:14px 0;border-bottom:1px solid #e6e8ee;break-inside:avoid}
.head{display:flex;flex-wrap:wrap;gap:8px;align-items:baseline;margin-bottom:6px}
.ref{font:12.5px ui-monospace,SFMono-Regular,Menlo,monospace;color:#5b6170}
.tag{font-size:11.5px;border:1px solid #c4c8d2;padding:1px 7px;white-space:nowrap}
.tag-full,.tag-backed,.tag-in_use{border-color:#1f7a4d;color:#1f7a4d}
.tag-failing{border-color:#b3261e;color:#b3261e;font-weight:600}
.tag-none,.tag-not_applicable,.tag-off{color:#5b6170}
.label{font-size:12px;color:#5b6170}
.small{font-size:13px;color:#3b404c}
.figs{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:13px;margin:6px 0 0;padding:0;list-style:none}
.mono{font:12.5px ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all}
footer{margin-top:40px;font-size:12px;color:#5b6170}
@page{margin:18mm 16mm}
@media print{body{padding:0;max-width:none}h2{break-after:avoid}a{text-decoration:none}}
`;

export interface ReportDocumentOptions {
  // The organisation the report is about. Falls back to the tenant id.
  organisation: string | null;
}

export function renderReportHtml(
  signed: SignedPack,
  options: ReportDocumentOptions,
): string {
  const { pack, signature } = signed;
  const f = pack.framework;
  const log = pack.evidenceLog;
  const controls = new Map(pack.controls.map((c) => [c.control, c]));
  const groups = [...new Set(pack.items.map((i) => i.group))];
  const organisation = options.organisation?.trim() || pack.tenantId;
  const title = `${f.name}: evidence report`;

  const summary = `
<div class="grid">
  <div class="stat"><b>${pack.summary.items}</b><span>items in the framework</span></div>
  <div class="stat"><b>${pack.summary.coverage.full + pack.summary.coverage.partial}</b><span>covered in full or in part</span></div>
  <div class="stat"><b>${pack.summary.evidence.backed + pack.summary.evidence.partly_backed}</b><span>backed by records in the period</span></div>
  <div class="stat"><b>${pack.summary.evidence.failing}</b><span>with a failing check</span></div>
</div>
<table>
  <tr><th>Coverage</th><th>Items</th><th>Evidence in the period</th><th>Items</th></tr>
  <tr><td>Full</td><td>${pack.summary.coverage.full}</td><td>Backed by records</td><td>${pack.summary.evidence.backed}</td></tr>
  <tr><td>Partial</td><td>${pack.summary.coverage.partial}</td><td>Partly backed</td><td>${pack.summary.evidence.partly_backed}</td></tr>
  <tr><td>Not covered</td><td>${pack.summary.coverage.none}</td><td>No activity</td><td>${pack.summary.evidence.no_activity}</td></tr>
  <tr><td></td><td></td><td>A check is failing</td><td>${pack.summary.evidence.failing}</td></tr>
  <tr><td></td><td></td><td>Not applicable</td><td>${pack.summary.evidence.not_applicable}</td></tr>
</table>`;

  const integrity = `
<table>
  <tr><th>Check</th><th>Result</th></tr>
  <tr><td>Evidence log, whole chain</td><td>${log.ok ? 'Passes' : `<strong>Fails</strong>: ${esc(log.problem ?? 'see the pack')}`}</td></tr>
  <tr><td>Entries checked</td><td>${log.checked.toLocaleString('en-US')}</td></tr>
  <tr><td>Entries signed</td><td>${log.signed.toLocaleString('en-US')} signed, ${log.unsigned.toLocaleString('en-US')} unsigned, ${log.invalid.toLocaleString('en-US')} invalid</td></tr>
  <tr><td>Last entry when this report was made</td><td>${log.headSeq === null ? 'The log is empty' : `number ${log.headSeq}`}${log.headHash ? `<br><span class="mono">${esc(log.headHash)}</span>` : ''}</td></tr>
  <tr><td>Sealed copies</td><td>${log.seals.enabled ? `${log.seals.count} seals, through entry ${log.seals.sealedThroughSeq ?? 'none'}` : 'Sealing is not turned on'}</td></tr>
</table>`;

  const items = groups
    .map((group) => {
      const rows = pack.items
        .filter((i) => i.group === group)
        .map(
          (i) => `
<div class="item">
  <div class="head">
    ${i.ref ? `<span class="ref">${esc(i.ref)}</span>` : ''}
    <h3>${esc(i.title)}</h3>
    ${tag(COVERAGE[i.coverage], i.coverage)}
    ${tag(EVIDENCE[i.evidenceStatus], i.evidenceStatus)}
  </div>
  <p class="small">${esc(i.why)}</p>
  ${i.gaps ? `<p class="small"><span class="label">Still for you to do or show.</span> ${esc(i.gaps)}</p>` : ''}
  ${i.unsure ? `<p class="small"><span class="label">Where we are unsure.</span> ${esc(i.unsure)}</p>` : ''}
  ${
    i.controls.length
      ? `<p class="small"><span class="label">Controls.</span> ${i.controls
          .map((c) => esc(controls.get(c)?.name ?? c))
          .join(', ')}</p>`
      : ''
  }
</div>`,
        )
        .join('');
      return `<h2>${esc(group)}</h2>${rows}`;
    })
    .join('');

  const controlRows = pack.controls
    .map(
      (c) => `
<div class="control">
  <div class="head"><h3>${esc(c.name)}</h3>${tag(CONTROL[c.status], c.status)}</div>
  <p class="small">${esc(c.what)}</p>
  <p class="small"><span class="label">In the period.</span> ${esc(c.summary)}</p>
  ${
    c.figures.length
      ? `<ul class="figs">${c.figures
          .map(
            (g) =>
              `<li><span class="label">${esc(g.label)}:</span> ${esc(figure(g.value))}</li>`,
          )
          .join('')}</ul>`
      : ''
  }
  ${
    c.samples.length
      ? `<p class="small" style="margin-top:6px"><span class="label">Example entries in the evidence log.</span> ${c.samples
          .map((s) => `number ${esc(s.seq)}`)
          .join(', ')}</p>`
      : ''
  }
</div>`,
    )
    .join('');

  const verify = signature
    ? `
<p class="small">This document is a view of a signed standards pack. The pack is the record: download it for the same framework and period, and check it with <span class="mono">scripts/verify-standards-pack.ts</span> from the Riskbound repository and the server's public key, obtained separately.</p>
<table>
  <tr><th>Pack</th><th></th></tr>
  <tr><td>Format</td><td class="mono">${esc(pack.format)}</td></tr>
  <tr><td>SHA-256 of the pack</td><td class="mono">${esc(signature.digestSha256)}</td></tr>
  <tr><td>Signed with</td><td>${esc(signature.algorithm)}, key <span class="mono">${esc(signature.keyId)}</span></td></tr>
  <tr><td>Signature</td><td class="mono">${esc(signature.signature)}</td></tr>
</table>`
    : `<p class="small"><strong>This server signs nothing, so this report is not backed by a signed pack.</strong> Nobody can check from the document alone that it was not changed. Turn evidence signing on before relying on a report.</p>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<p class="kicker">Evidence report</p>
<h1>${esc(f.name)}</h1>
<p class="meta">${esc(f.publisher)}, ${esc(f.edition)}</p>
<p class="meta">Prepared for ${esc(organisation)}. Records from ${esc(day(pack.window.from))} to ${esc(day(pack.window.to))} (${pack.window.days} days). Made ${esc(day(pack.generatedAt))}.</p>

<div class="note"><strong>What this is.</strong> ${esc(pack.disclaimer)}</div>
<p class="small">${esc(f.scope)}</p>

<h2>Summary</h2>
${summary}

<h2>Integrity of the records</h2>
${integrity}

${items}

<h2>Controls and what the records show</h2>
${controlRows}

<h2>How to check this report</h2>
${verify}

<footer>
<p>Framework text: ${esc(f.source)}. Mapping version ${esc(f.catalogVersion)}. Organisation id <span class="mono">${esc(pack.tenantId)}</span>.</p>
<p>Made by Riskbound from the organisation's own records. To save as a PDF, print this page and choose "Save as PDF".</p>
</footer>
</body>
</html>
`;
}
