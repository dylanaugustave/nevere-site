import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256Pattern, versionKey } from './audio-version.mjs';

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const beatFields = new Set([
  'id', 'slug', 'title', 'bpm', 'key', 'tags', 'filterTags', 'root', 'peaks',
  'loudness', 'lufs', 'homeDownload', 'download', 'legacyAudioSha256',
]);
const audioFields = new Set(['file', 'legacyAudioSha256']);

function unique(items, label) {
  if (new Set(items).size !== items.length) throw new Error(`Duplicate ${label} in catalog.json`);
}

function validText(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max &&
    value.trim() === value && !/[\x00-\x1f\x7f]/u.test(value);
}

function validateFields(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a catalog entry object');
  for (const field of Object.keys(value)) {
    if (!allowed.has(field)) throw new Error(`Unexpected catalog field: ${field}`);
  }
  if (value.legacyAudioSha256 !== undefined && !sha256Pattern.test(value.legacyAudioSha256)) {
    throw new Error('Invalid legacy audio SHA-256 in catalog.json');
  }
}

function validateBeat(beat) {
  validateFields(beat, beatFields);
  if (typeof beat.slug !== 'string' || beat.slug.length > 80 || !slugPattern.test(beat.slug) ||
    typeof beat.id !== 'string' || !/^\d{2,6}$/.test(beat.id) || !validText(beat.title, 100) || !validText(beat.key, 32) ||
    !Number.isInteger(beat.bpm) || beat.bpm < 20 || beat.bpm > 400) {
    throw new Error(`Invalid beat metadata for ${beat.slug ?? 'unknown beat'}`);
  }
  for (const field of ['tags', 'filterTags']) {
    if (!Array.isArray(beat[field]) || !beat[field].length || beat[field].length > 12 ||
      !beat[field].every(tag => validText(tag, 40))) throw new Error(`Invalid ${field} for ${beat.slug}`);
  }
  if (beat.peaks !== undefined && (!Array.isArray(beat.peaks) || beat.peaks.length !== 28 ||
    !beat.peaks.every(value => Number.isFinite(value) && value >= 0 && value <= 1))) {
    throw new Error(`Expected 28 normalized peaks for ${beat.slug}`);
  }
  for (const field of ['root', 'loudness', 'lufs']) {
    if (beat[field] !== undefined && !Number.isFinite(beat[field])) throw new Error(`Invalid ${field} for ${beat.slug}`);
  }
  for (const field of ['homeDownload', 'download']) {
    if (beat[field] !== undefined && (!validText(beat[field], 140) || !beat[field].endsWith('.mp3') || /[/\\]/.test(beat[field]))) {
      throw new Error(`Invalid ${field} for ${beat.slug}`);
    }
  }
}

export async function loadCatalog(root) {
  const data = JSON.parse(await readFile(join(root, 'catalog.json'), 'utf8'));
  if (!Array.isArray(data?.beats) || !data.beats.length || !Array.isArray(data.unlistedAudio) || Object.keys(data).length !== 2) {
    throw new Error('catalog.json requires beats and unlistedAudio arrays');
  }
  data.beats.forEach(validateBeat);
  unique(data.beats.map(beat => beat.id), 'beat ID');
  for (const entry of data.unlistedAudio) {
    validateFields(entry, audioFields);
    if (typeof entry.file !== 'string' || entry.file.length > 84 || !entry.file.endsWith('.mp3') ||
      !slugPattern.test(entry.file.slice(0, -4))) throw new Error('Invalid unlisted MP3 name');
  }

  const sources = [...data.beats.map(beat => ({ ...beat, file: `${beat.slug}.mp3` })), ...data.unlistedAudio];
  unique(sources.map(source => source.file), 'MP3 filename');
  const manifest = {};
  for (const source of sources) {
    const path = join(root, source.file);
    const info = await stat(path).catch(error => {
      if (error.code === 'ENOENT') throw new Error(`Missing catalog MP3: ${source.file}`);
      throw error;
    });
    if (!info.isFile() || await realpath(path) !== path || info.size === 0 || info.size > 100 * 1024 * 1024) {
      throw new Error(`Expected a regular MP3 of up to 100 MiB: ${source.file}`);
    }
    const bytes = await readFile(path);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    manifest[source.file] = {
      key: sha256 === source.legacyAudioSha256 ? source.file : versionKey(source.file, sha256),
      sha256,
      md5: createHash('md5').update(bytes).digest('hex'),
      size: bytes.length,
      ...(source.legacyAudioSha256 && { legacySha256: source.legacyAudioSha256 }),
    };
  }
  return { beats: data.beats, manifest };
}
