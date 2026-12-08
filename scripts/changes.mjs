#!/usr/bin/env node
// Change notes: the release notes, written when the change is made.
//
// A pull request that changes what a user sees adds one small file to
// .changes/ (see .changes/README.md). At release time those files become a
// section of CHANGELOG.md, and the release workflow puts that section on
// the GitHub release.
//
//   node scripts/changes.mjs check            every note is well formed
//   node scripts/changes.mjs preview          what the next section would say
//   node scripts/changes.mjs release 0.9.0    write the section, delete the notes
//   node scripts/changes.mjs notes 0.9.0      print that version's section
//
// Plain Node with no packages, so a workflow can run it without installing
// anything.
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NOTES_DIR = join(ROOT, '.changes');
const CHANGELOG = join(ROOT, 'CHANGELOG.md');
// New sections go straight after this line of CHANGELOG.md.
const MARKER = '<!-- releases -->';

// In the order they are printed.
const TYPES = { added: 'Added', changed: 'Changed', fixed: 'Fixed', security: 'Security' };
const AREAS = ['api', 'sdk', 'sdk-python', 'gateway', 'dashboard', 'cli', 'deploy', 'docs', 'enterprise'];

function fail(message) {
  console.error(message);
  process.exit(1);
}

// Reads every note. Returns the notes and a list of problems.
function readNotes() {
  const notes = [];
  const problems = [];
  const files = readdirSync(NOTES_DIR)
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .sort();
  for (const file of files) {
    const bad = (why) => problems.push(`.changes/${file}: ${why}`);
    if (!/^[a-z0-9][a-z0-9-]*\.md$/.test(file)) bad('name it in lower case with dashes, such as fix-long-group-names.md');
    const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(readFileSync(join(NOTES_DIR, file), 'utf8'));
    if (!match) {
      bad('must start with a --- block that holds type and area');
      continue;
    }
    const head = {};
    for (const line of match[1].split('\n')) {
      const pair = /^([a-z]+):\s*(\S+)\s*$/.exec(line);
      if (!pair) bad(`cannot read the line "${line}"`);
      else head[pair[1]] = pair[2];
    }
    const text = match[2].trim().replace(/\s*\n\s*/g, ' ');
    if (!(head.type in TYPES)) bad(`type must be one of: ${Object.keys(TYPES).join(', ')}`);
    if (!AREAS.includes(head.area)) bad(`area must be one of: ${AREAS.join(', ')}`);
    for (const key of Object.keys(head)) {
      if (key !== 'type' && key !== 'area') bad(`unknown key "${key}"`);
    }
    if (!text) bad('say what changed, in a sentence or two');
    if (text.length > 400) bad('keep it under 400 characters. The pull request holds the detail');
    if (text.includes(String.fromCharCode(0x2014))) bad('no em-dash characters');
    notes.push({ file, type: head.type, area: head.area, text });
  }
  return { notes, problems };
}

function section(notes) {
  const out = [];
  for (const [type, title] of Object.entries(TYPES)) {
    const of = notes.filter((n) => n.type === type);
    if (!of.length) continue;
    out.push(`### ${title}`, '', ...of.map((n) => `- ${n.text}`), '');
  }
  return out.join('\n').trimEnd();
}

function mustBeVersion(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) fail('Give the version as 0.9.0, with no v');
}

// The body of one version's section, without its heading. Null if absent.
function sectionOf(version) {
  const text = readFileSync(CHANGELOG, 'utf8');
  const start = text.split('\n').findIndex((l) => l.startsWith(`## ${version} `) || l === `## ${version}`);
  if (start < 0) return null;
  const lines = text.split('\n').slice(start + 1);
  const end = lines.findIndex((l) => l.startsWith('## '));
  return (end < 0 ? lines : lines.slice(0, end)).join('\n').trim();
}

const [command, version] = process.argv.slice(2);
const { notes, problems } = readNotes();

if (command === 'check') {
  if (problems.length) fail(problems.join('\n'));
  console.log(`${notes.length} change note(s), all well formed`);
} else if (command === 'preview') {
  if (problems.length) fail(problems.join('\n'));
  console.log(notes.length ? section(notes) : 'No change notes waiting.');
} else if (command === 'release') {
  mustBeVersion(version);
  if (problems.length) fail(problems.join('\n'));
  if (!notes.length) fail('No change notes in .changes/. Nothing to release.');
  if (sectionOf(version) !== null) fail(`CHANGELOG.md already has ${version}`);
  const text = readFileSync(CHANGELOG, 'utf8');
  if (!text.includes(MARKER)) fail(`CHANGELOG.md has lost its "${MARKER}" line`);
  const date = new Date().toISOString().slice(0, 10);
  const added = `${MARKER}\n\n## ${version} (${date})\n\n${section(notes)}`;
  writeFileSync(CHANGELOG, text.replace(MARKER, added));
  for (const n of notes) rmSync(join(NOTES_DIR, n.file));
  console.log(`Wrote ${version} to CHANGELOG.md from ${notes.length} note(s) and deleted them.`);
} else if (command === 'notes') {
  mustBeVersion(version);
  const body = sectionOf(version);
  if (body === null) fail(`CHANGELOG.md has no section for ${version}`);
  console.log(body);
} else {
  fail('usage: node scripts/changes.mjs check | preview | release <version> | notes <version>');
}
