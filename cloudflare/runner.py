"""Process a single authenticated Publisher request on the isolated runner branch."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.parse
import urllib.request

REPO = "https://github.com/dylanaugustave/nevere-site.git"
PREVIEW = "migration/cloudflare"
RELEASE = "release/cloudflare"
ORIGINS = {
    "oaisdmntprcentralus.blob.core.windows.net",
    "sdmntprcentralus.oaiusercontent.com",
    "files.oaiusercontent.com",
}
WORK = Path(os.environ["RUNNER_TEMP"])
CHECKOUT = WORK / "candidate"
SOURCE = WORK / "source.audio"
REQUEST = json.loads(Path("publisher-request.json").read_text())


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def git(*args, env=None):
    return subprocess.check_output(["git", *args], cwd=CHECKOUT, text=True, env=env).strip()


def grant(name):
    record = json.loads(os.environ.pop(name))
    require(record["id"] == REQUEST["id"], "Stale authorization")
    return record["value"]


class DirectOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def download():
    url = grant("INTAKE")
    parsed = urllib.parse.urlsplit(url)
    require(parsed.scheme == "https" and parsed.netloc in ORIGINS, "Invalid attachment origin")
    opener = urllib.request.build_opener(DirectOnly())
    digest = hashlib.sha256()
    count = 0
    try:
        with opener.open(url, timeout=60) as response, SOURCE.open("xb") as output:
            require(response.status == 200, "Invalid HTTP response")
            while block := response.read(1024 * 1024):
                count += len(block)
                require(count <= 128 * 1024 * 1024, "Size exceeded")
                digest.update(block)
                output.write(block)
    except Exception:
        sys.exit("Attachment unavailable, expired, redirected or too large. Restage with a fresh attachment.")
    require(count == REQUEST["bytes"] and digest.hexdigest() == REQUEST["sha256"], "Attachment integrity failure")


def published_audio_sha(slug):
    with subprocess.Popen(["git", "show", REQUEST["production"] + ":" + slug + ".mp3"],
                          cwd=CHECKOUT, stdout=subprocess.PIPE) as process:
        digest = hashlib.file_digest(process.stdout, "sha256").hexdigest()
        require(process.wait() == 0, "Published audio is unavailable")
    return digest


def stage():
    subprocess.run(["git", "clone", "--quiet", "--branch", PREVIEW, REPO, str(CHECKOUT)], check=True)
    require(git("rev-parse", "HEAD") == REQUEST["base"], "Preview base changed")
    require(git("rev-parse", "origin/" + RELEASE) == REQUEST["production"], "Production base changed")
    slug = REQUEST["slug"]
    require(re.fullmatch("[a-z0-9]+(-[a-z0-9]+)*", slug), "Invalid slug")
    replacement = REQUEST.get("replace_sha256")
    if replacement:
        require(re.fullmatch("[0-9a-f]{64}", replacement) and published_audio_sha(slug) == replacement,
                "Published audio does not match the expected revision")
        tool = Path(__file__).resolve().with_name("stage-beat.py")
        args = ["python3", str(tool), str(SOURCE), "--checkout", str(CHECKOUT), "--slug", slug,
                "--sha256", REQUEST["sha256"], "--replace-sha256", replacement, "--catalog-id", REQUEST["catalog_id"]]
    else:
        args = ["python3", "cloudflare/stage-beat.py", str(SOURCE), "--sha256", REQUEST["sha256"]]
        for field in ["title", "slug", "bpm", "key", "filter"]:
            args.append("--" + field + "=" + str(REQUEST[field]))
        args.extend("--tag=" + tag for tag in REQUEST["tags"])
    result = json.loads(subprocess.check_output(args, cwd=CHECKOUT, text=True))
    SOURCE.unlink()
    require(result["source_sha256"] == REQUEST["sha256"], "Source changed")
    if REQUEST["format"] == "mp3":
        require(result["audio_sha256"] == REQUEST["sha256"], "MP3 changed")
    else:
        require(result["bit_rate"] == 320000, "Incorrect conversion bitrate")
    subprocess.run(["npm", "ci", "--prefix", "cloudflare", "--ignore-scripts"], cwd=CHECKOUT, check=True)
    subprocess.run(["node", "cloudflare/build.mjs"], cwd=CHECKOUT, check=True)
    tests = sorted(str(path) for path in (CHECKOUT / "cloudflare").glob("*.test.mjs"))
    subprocess.run(["node", "--test", *tests], cwd=CHECKOUT, check=True)
    manifest = json.loads((CHECKOUT / ".cloudflare-runtime/audio.json").read_text())
    require(manifest[slug + ".mp3"]["sha256"] == result["audio_sha256"], "Manifest mismatch")
    git("add", "--", "catalog.json", slug + ".mp3")
    require(set(git("diff", "--cached", "--name-only").splitlines()) == {"catalog.json", slug + ".mp3"}, "Unexpected change")
    git("diff", "--cached", "--check")
    git("config", "user.name", "Nevere Publisher")
    git("config", "user.email", "nevere-publisher@users.noreply.github.com")
    # The initial release tip can be a separate commit with identical application code.
    # A second parent permits exact, non-force promotion after approval.
    parents = ["-p", REQUEST["base"]]
    ancestry = subprocess.run(["git", "merge-base", "--is-ancestor", REQUEST["production"], REQUEST["base"]], cwd=CHECKOUT).returncode
    require(ancestry in (0, 1), "Cannot establish release history")
    production_eligible = True
    if replacement or ancestry:
        # Independently advanced production commits are valid only when the
        # preview tree matches production, apart from its staging-only helper.
        # Do not carry pending catalog edits or unrelated code into production.
        changes = git("diff", "--name-status", "--no-renames",
                      REQUEST["production"], REQUEST["base"]).splitlines()
        equivalent = all(change == "A\tcloudflare/stage-beat.py" for change in changes)
        if not replacement:
            require(equivalent, "Diverged preview and production trees require review")
        production_eligible = equivalent
        if ancestry and equivalent:
            parents.extend(["-p", REQUEST["production"]])
    message = f"Nevere {REQUEST['id']} [cloudflare full regression]"
    if production_eligible:
        message += " [cloudflare production release]"
    integrity = "Audio-SHA256: " + result["audio_sha256"] + "\nSource-SHA256: " + REQUEST["sha256"]
    if replacement:
        integrity += "\nPrevious-Audio-SHA256: " + replacement
    sha = git("commit-tree", git("write-tree"), *parents, "-m", message, "-m",
              integrity)
    (WORK / "candidate.sha").write_text(sha)


def push():
    token = grant("PREVIEW_GRANT")
    sha = (WORK / "candidate.sha").read_text().strip()
    require(re.fullmatch("[0-9a-f]{40}", sha), "Invalid Git commit")
    require(git("rev-parse", sha + "^1") == REQUEST["base"], "Unexpected base")
    auth = base64.b64encode(("x-access-token:" + token).encode()).decode()
    env = dict(os.environ, GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="http.https://github.com/.extraheader",
               GIT_CONFIG_VALUE_0="AUTHORIZATION: basic " + auth, GIT_TERMINAL_PROMPT="0")
    git("push", REPO, sha + ":refs/heads/" + PREVIEW, env=env)
    print("Nevere candidate " + sha)


if __name__ == "__main__":
    require(os.environ["GITHUB_REF"] == "refs/heads/publisher/runner", "Wrong runner branch")
    require(re.fullmatch("[0-9a-f]{32}", REQUEST["id"]), "Invalid release ID")
    {"download": download, "stage": stage, "push": push}[sys.argv[1]]()
