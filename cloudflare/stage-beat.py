#!/usr/bin/env python3
"""Prepare a create-only beat addition in a migration/cloudflare checkout."""
import argparse
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT))
from peaks import compute_loudness, compute_lufs, compute_peaks

PREVIEW_BRANCH = "migration/cloudflare"
MAX_SOURCE_BYTES = 128 * 1024 * 1024
MAX_MP3_BYTES = 100 * 1024 * 1024


def run(*args, timeout=180):
    return subprocess.run(
        args, cwd=ROOT, check=True, capture_output=True, text=True, timeout=timeout
    ).stdout


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def inspect(path):
    report = json.loads(run(
        "ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json",
        str(path), timeout=60,
    ))
    container = report["format"]
    audio = [stream for stream in report["streams"] if stream["codec_type"] == "audio"]
    duration = float(container.get("duration", 0))
    if len(audio) != 1 or audio[0]["channels"] not in (1, 2) or not math.isfinite(duration) or duration <= 0:
        raise ValueError("Expected one nonempty mono or stereo audio stream")
    return container["format_name"], audio[0], duration


def title_key(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def render_catalog(original, catalog, beat):
    # Keep existing catalog records byte-for-byte wherever the checkout uses its standard layout.
    closing = re.search(r'(?m)^  \],(?=\n  "unlistedAudio":)', original)
    catalog["beats"].append(beat)
    if closing:
        entry = "\n".join("    " + line for line in json.dumps(beat, ensure_ascii=False, indent=2).splitlines())
        prefix = original[:closing.start()].rstrip()
        updated = f"{prefix},\n{entry}\n{original[closing.start():]}"
        if json.loads(updated) == catalog:
            return updated
    return json.dumps(catalog, ensure_ascii=False, indent=2) + "\n"


def stage(args):
    if run("git", "branch", "--show-current").strip() != PREVIEW_BRANCH:
        raise ValueError(f"Use an isolated {PREVIEW_BRANCH} checkout")
    title = args.title.strip()
    if not title or len(title) > 100 or re.search(r"[\x00-\x1f\x7f]", title):
        raise ValueError("Invalid title")
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", args.slug) or len(args.slug) > 80:
        raise ValueError("Use a lowercase hyphenated slug of up to 80 characters")
    if not 20 <= args.bpm <= 400 or not re.fullmatch(r"[A-G](?:#|b)? (?:maj|min)", args.key):
        raise ValueError("Supply a BPM from 20 to 400 and a key such as G maj")
    if len(args.tag) > 12 or len(set(args.tag)) != len(args.tag) or any(
        not tag or len(tag) > 40 or tag.strip() != tag or re.search(r"[\x00-\x1f\x7f]", tag)
        for tag in args.tag
    ):
        raise ValueError("Supply up to 12 distinct display tags")

    catalog_path = ROOT / "catalog.json"
    original = catalog_path.read_text(encoding="utf-8")
    catalog = json.loads(original)
    beats = catalog["beats"]
    if args.filter not in {value for beat in beats for value in beat["filterTags"]}:
        raise ValueError("Use an existing catalog filter")
    target = ROOT / f"{args.slug}.mp3"
    if any(beat["slug"] == args.slug or title_key(beat["title"]) == title_key(title) for beat in beats):
        raise ValueError("Duplicate title or slug")
    if target.exists() or target.is_symlink():
        raise ValueError(f"Refusing to overwrite {target.name}")
    beat_id = f"{max(int(beat['id']) for beat in beats) + 1:02d}"
    if len(beat_id) > 6 or any(int(beat["id"]) == int(beat_id) for beat in beats):
        raise ValueError("Could not allocate a unique catalog ID")

    source = args.source.resolve(strict=True)
    if not source.is_file() or not 0 < source.stat().st_size <= MAX_SOURCE_BYTES:
        raise ValueError("Expected an audio file of up to 128 MiB")
    with tempfile.TemporaryDirectory(prefix=".stage-beat-", dir=ROOT) as directory:
        temporary = Path(directory)
        snapshot = temporary / "input"
        shutil.copyfile(source, snapshot)
        source_hash = digest(snapshot)
        if args.sha256 and source_hash != args.sha256:
            raise ValueError("Source SHA-256 mismatch")
        container, stream, _ = inspect(snapshot)
        output = temporary / "output.mp3"
        if container == "mp3" and stream["codec_name"] == "mp3":
            shutil.copyfile(snapshot, output)
        elif container == "wav":
            sample_rate = stream["sample_rate"]
            if sample_rate not in {"32000", "44100", "48000"}:
                sample_rate = "44100"
            run(
                "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-n", "-i", str(snapshot),
                "-map", "0:a:0", "-map_metadata", "-1", "-ar", sample_rate,
                "-c:a", "libmp3lame", "-b:a", "320k", str(output),
            )
        else:
            raise ValueError("Supply WAV or MP3 audio")
        output_container, output_stream, duration = inspect(output)
        if output_container != "mp3" or output_stream["codec_name"] != "mp3":
            raise ValueError("Expected MP3 output")
        bit_rate = int(output_stream["bit_rate"])
        if container == "wav" and bit_rate != 320000:
            raise ValueError("WAV conversion did not produce 320 kbps MP3")
        if not 0 < output.stat().st_size <= MAX_MP3_BYTES:
            raise ValueError("MP3 output exceeds the repository file size limit")
        output_hash = digest(output)
        if container == "mp3" and output_hash != source_hash:
            raise ValueError("Existing MP3 bytes changed")
        for existing in ROOT.glob("*.mp3"):
            if digest(existing) in {source_hash, output_hash}:
                raise ValueError(f"Duplicate audio already present in {existing.name}")
        run("ffmpeg", "-nostdin", "-v", "error", "-xerror", "-i", str(output), "-map", "0:a:0", "-f", "null", "-")
        peaks = compute_peaks(output)
        loudness = compute_loudness(output)
        lufs = compute_lufs(output)
        if not loudness or not math.isfinite(lufs):
            raise ValueError("Audio analysis found no usable signal")
        beat = {
            "id": beat_id, "slug": args.slug, "title": title, "bpm": args.bpm, "key": args.key,
            "tags": args.tag, "filterTags": [args.filter], "peaks": peaks,
            "loudness": loudness, "lufs": lufs, "homeDownload": target.name, "download": f"{title}.mp3",
        }
        if "/" in title or "\\" in title:
            raise ValueError("Title contains a download filename separator")
        replacement = temporary / "catalog.json"
        replacement.write_text(render_catalog(original, catalog, beat), encoding="utf-8")
        if catalog_path.read_text(encoding="utf-8") != original:
            raise ValueError("Catalog changed while preparing this beat")
        os.link(output, target)
        try:
            os.replace(replacement, catalog_path)
        except OSError:
            target.unlink()
            raise
        print(json.dumps({
            "id": beat_id, "file": target.name, "bytes": target.stat().st_size,
            "source_sha256": source_hash, "audio_sha256": output_hash, "duration_seconds": duration,
            "bit_rate": bit_rate, "sample_rate": int(output_stream["sample_rate"]),
            "channels": output_stream["channels"], "lufs": lufs, "waveform_bars": len(peaks),
        }))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--title", required=True)
    parser.add_argument("--slug", required=True)
    parser.add_argument("--bpm", required=True, type=int)
    parser.add_argument("--key", required=True)
    parser.add_argument("--tag", required=True, action="append")
    parser.add_argument("--filter", required=True)
    parser.add_argument("--sha256", help="Expected SHA-256 of the source attachment")
    args = parser.parse_args()
    try:
        git_dir = Path(run("git", "rev-parse", "--absolute-git-dir").strip())
        with (git_dir / "nevere-stage-beat.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            stage(args)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(1, f"Beat staging failed: {error}\n")


if __name__ == "__main__":
    main()
