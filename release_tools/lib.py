"""Offline building blocks for the signed Haushaltsplan-Dashboard release (Release Contract v1).

The release artifact is an OCI image in the PRIVATE GHCR package, bound by its registry digest. A Docker image
is not bit-for-bit reproducible, so the digest only exists after the build. The flow is
therefore two-staged:

1. ``release-candidate.yml`` (no OIDC) tests, builds and pushes ``:<version>`` and reports
   the digest.
2. The owner signs an external Ed25519 approval over repository, workflow, tag, commit,
   image and digest. ``release.yml`` re-checks that approval and the registry documents
   (digest, linux/amd64, revision/version labels) and only then signs the manifest with
   Sigstore.

Nothing here signs, uploads or publishes. Schema validity and a matching digest are never
treated as authentication: the Sigstore identity (repo + workflow + tag + commit + trigger)
and the external approval are separate gates.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

REPOSITORY = "fab242/haushaltsplan-dashboard"
PROJECT = "haushaltsplan-dashboard"
IMAGE = "ghcr.io/fab242/haushaltsplan-dashboard"
SOURCE_URL = "https://github.com/fab242/haushaltsplan-dashboard"
WORKFLOW = ".github/workflows/release.yml"
CANDIDATE_WORKFLOW = ".github/workflows/release-candidate.yml"
EVENT = "workflow_dispatch"
VERSION_FILE = "package.json"
LOCK_FILE = "package-lock.json"
MIN_UNRAID_VERSION = "7.3.0"
PLATFORM = "linux/amd64"
MANIFEST_NAME = "release-manifest.json"
BUNDLE_NAME = "release-manifest.sigstore.json"
SCHEMA_PATH = Path(__file__).resolve().parent / "release-manifest-v1.schema.json"

# No prerelease suffix (the bridge would list it as a stable release) and no build metadata.
TAG = re.compile(r"^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")
SHA = re.compile(r"[0-9a-f]{40}")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
NONCE = re.compile(r"[0-9a-f]{32}")
B64URL = re.compile(r"[A-Za-z0-9_-]+")

MAX_JSON = 1024 * 1024
MAX_MANIFEST = 64 * 1024
MAX_CONFIG = 256 * 1024
MAX_APPROVAL_WINDOW = 900

LABEL_REVISION = "org.opencontainers.image.revision"
LABEL_VERSION = "org.opencontainers.image.version"
LABEL_SOURCE = "org.opencontainers.image.source"

OCI_MANIFEST = "application/vnd.oci.image.manifest.v1+json"
DOCKER_MANIFEST = "application/vnd.docker.distribution.manifest.v2+json"
OCI_INDEX = "application/vnd.oci.image.index.v1+json"
DOCKER_LIST = "application/vnd.docker.distribution.manifest.list.v2+json"
_IMAGE_MANIFESTS = frozenset({OCI_MANIFEST, DOCKER_MANIFEST})
_INDEXES = frozenset({OCI_INDEX, DOCKER_LIST})
_CONFIGS = frozenset({"application/vnd.oci.image.config.v1+json",
                      "application/vnd.docker.container.image.v1+json"})

# Independent trust anchor: SHA-256 of the raw 32-byte PUBLIC Ed25519 key of the release
# approver. This is the owner's single approver key shared by all projects (owner decision
# 13.11.2026, MCP U7c; a leak would affect all of them). Approvals stay repo-specific: the
# signature covers DOMAIN plus repository, workflow, tag, commit, image and digest, so an
# approval for another project is never valid here. This value must never come from workflow inputs,
# variables or environment; changing it needs its own approved PR.
TRUSTED_APPROVER_ED25519_PUBLIC_KEY_SHA256 = "f24125d2c0e4cc744b293690f9223664d97496c3336824b783e93bc1c36c2162"
DOMAIN = b"HAUSHALTSPLAN-DASHBOARD-RELEASE-EXTERNAL-APPROVAL-V1\x00"
PURPOSE = "haushaltsplan-dashboard-release-public-log-and-signature-v1"
APPROVAL_FIELDS = frozenset({
    "schema_version", "purpose", "repository", "workflow", "event", "ref",
    "source_commit", "image", "image_digest", "public_log_consent",
    "issued_at", "expires_at", "nonce",
})


class ReleaseError(ValueError):
    """Safe, generic validation failure; messages never carry secrets."""


def _no_duplicates(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise ReleaseError("Duplicate JSON key")
        out[key] = value
    return out


def _bad_constant(_value):
    raise ReleaseError("Invalid JSON constant")


def load_json(raw: bytes, *, limit: int = MAX_JSON) -> dict:
    if not isinstance(raw, bytes) or not 0 < len(raw) <= limit:
        raise ReleaseError("JSON absent or too large")
    try:
        obj = json.loads(raw.decode("utf-8"), object_pairs_hook=_no_duplicates,
                         parse_constant=_bad_constant)
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise ReleaseError("Invalid JSON") from exc
    if not isinstance(obj, dict):
        raise ReleaseError("JSON must be an object")
    return obj


def validate_schema(document: dict) -> None:
    from jsonschema import Draft202012Validator

    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    if list(Draft202012Validator(schema).iter_errors(document)):
        raise ReleaseError("Manifest fails Release Contract v1")


def sha256_digest(payload: bytes) -> str:
    return "sha256:" + hashlib.sha256(payload).hexdigest()


def _json_version(path: Path) -> str:
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise ReleaseError("Version file unreadable") from exc
    version = load_json(raw, limit=8 * MAX_JSON).get("version")
    if not isinstance(version, str) or not TAG.fullmatch("v" + version):
        raise ReleaseError("Version missing or invalid")
    return version


def app_version(root: Path) -> str:
    """``version`` from package.json; package-lock.json must agree (top level and root package)."""
    root = Path(root)
    version = _json_version(root / VERSION_FILE)
    try:
        lock = load_json((root / LOCK_FILE).read_bytes(), limit=8 * MAX_JSON)
    except OSError as exc:
        raise ReleaseError("Lock file unreadable") from exc
    packages = lock.get("packages")
    inner = packages.get("") if isinstance(packages, dict) else None
    if lock.get("version") != version or not isinstance(inner, dict) or inner.get("version") != version:
        raise ReleaseError("package-lock.json version does not match package.json")
    return version


def check_tag(tag: str, root: Path) -> str:
    """Tag must be v<MAJOR.MINOR.PATCH> and equal the package.json version."""
    if not isinstance(tag, str) or not TAG.fullmatch(tag):
        raise ReleaseError("Unexpected release tag")
    version = app_version(root)
    if tag[1:] != version:
        raise ReleaseError("Tag does not match the package version")
    return version


def _check_ids(tag, commit, digest) -> None:
    if (not isinstance(tag, str) or not TAG.fullmatch(tag)
            or not isinstance(commit, str) or not SHA.fullmatch(commit)
            or not isinstance(digest, str) or not DIGEST.fullmatch(digest)):
        raise ReleaseError("Unexpected release tag, commit or digest")


# ---------------------------------------------------------------- registry documents

def _platform(entry) -> tuple:
    plat = entry.get("platform") if isinstance(entry, dict) else None
    if not isinstance(plat, dict):
        return ("", "", "")
    return (plat.get("os", ""), plat.get("architecture", ""), plat.get("variant", ""))


def _is_attestation(entry: dict) -> bool:
    notes = entry.get("annotations")
    return (_platform(entry)[:2] == ("unknown", "unknown") and isinstance(notes, dict)
            and notes.get("vnd.docker.reference.type") == "attestation-manifest")


def select_platform_manifest(index_raw: bytes) -> str:
    """Return the digest of the single linux/amd64 image manifest inside an index.

    Allowed besides it: only BuildKit attestation manifests (unknown/unknown). Anything
    else (a second platform, an arm64 entry, nested indexes) fails closed.
    """
    index = load_json(index_raw, limit=MAX_MANIFEST)
    if index.get("schemaVersion") != 2 or index.get("mediaType") not in _INDEXES:
        raise ReleaseError("Unexpected image index")
    entries = index.get("manifests")
    if not isinstance(entries, list) or not 1 <= len(entries) <= 8:
        raise ReleaseError("Unexpected image index entries")
    images = [e for e in entries if not (isinstance(e, dict) and _is_attestation(e))]
    if len(images) != 1:
        raise ReleaseError("Image index must contain exactly one platform image")
    entry = images[0]
    if (entry.get("mediaType") not in _IMAGE_MANIFESTS
            or _platform(entry) != ("linux", "amd64", "")
            or not isinstance(entry.get("digest"), str) or not DIGEST.fullmatch(entry["digest"])):
        raise ReleaseError("Image index does not point at exactly one linux/amd64 image")
    return entry["digest"]


def verify_image_documents(top: bytes, config: bytes, *, digest: str, commit: str,
                           version: str, child: bytes | None = None) -> str:
    """Bind the registry digest to linux/amd64 and to the commit/version labels.

    ``top`` is the document addressed by ``digest`` (an image manifest, or an index with
    one linux/amd64 image whose manifest is ``child``); ``config`` is the image config
    blob. All bindings are by SHA-256, so transport is not trusted.
    """
    if not isinstance(digest, str) or not DIGEST.fullmatch(digest):
        raise ReleaseError("Invalid image digest")
    if (not isinstance(commit, str) or not SHA.fullmatch(commit)
            or not isinstance(version, str) or not TAG.fullmatch("v" + version)):
        raise ReleaseError("Invalid commit or version")
    if not isinstance(top, bytes) or not 0 < len(top) <= MAX_MANIFEST or sha256_digest(top) != digest:
        raise ReleaseError("Registry document does not match the image digest")
    kind = load_json(top, limit=MAX_MANIFEST).get("mediaType")
    if kind in _INDEXES:
        child_digest = select_platform_manifest(top)
        if (not isinstance(child, bytes) or not 0 < len(child) <= MAX_MANIFEST
                or sha256_digest(child) != child_digest):
            raise ReleaseError("Platform manifest does not match the image index")
        manifest_raw = child
    elif kind in _IMAGE_MANIFESTS:
        if child is not None:
            raise ReleaseError("Unexpected platform manifest for a single image")
        manifest_raw = top
    else:
        raise ReleaseError("Unsupported registry media type")
    manifest = load_json(manifest_raw, limit=MAX_MANIFEST)
    descriptor = manifest.get("config")
    layers = manifest.get("layers")
    if (manifest.get("schemaVersion") != 2 or manifest.get("mediaType") not in _IMAGE_MANIFESTS
            or not isinstance(descriptor, dict) or descriptor.get("mediaType") not in _CONFIGS
            or not isinstance(layers, list) or not layers):
        raise ReleaseError("Unexpected image manifest")
    if (not isinstance(config, bytes) or not 0 < len(config) <= MAX_CONFIG
            or descriptor.get("digest") != sha256_digest(config)
            or descriptor.get("size") != len(config)):
        raise ReleaseError("Image config does not match the manifest")
    cfg = load_json(config, limit=MAX_CONFIG)
    if cfg.get("os") != "linux" or cfg.get("architecture") != "amd64" or "variant" in cfg:
        raise ReleaseError("Image is not linux/amd64")
    inner = cfg.get("config")
    labels = inner.get("Labels") if isinstance(inner, dict) else None
    if (not isinstance(labels, dict) or labels.get(LABEL_REVISION) != commit
            or labels.get(LABEL_VERSION) != version or labels.get(LABEL_SOURCE) != SOURCE_URL):
        raise ReleaseError("Image labels do not match the release commit and version")
    return PLATFORM


# ---------------------------------------------------------------- manifest

def build_manifest(root: Path, *, tag: str, source_commit: str, digest: str) -> bytes:
    _check_ids(tag, source_commit, digest)
    version = check_tag(tag, root)
    manifest = {
        "schema_version": 1,
        "project_id": PROJECT,
        "source_repository": REPOSITORY,
        "source_commit": source_commit,
        "version": version,
        "target": "unraid_container",
        "artifact": {"type": "oci_image", "image": IMAGE, "digest": digest},
        "signature": {"type": "sigstore_bundle", "artifact": BUNDLE_NAME},
        "compatibility": {"min_unraid_version": MIN_UNRAID_VERSION},
        "activation": {"restart_required": True, "reload_required": False},
        # First signed release: no previous signed version exists, so the contract
        # cannot claim a supported rollback (it would require previous_version).
        "rollback": {"supported": False, "requires_backup": True},
    }
    validate_schema(manifest)
    return (json.dumps(manifest, sort_keys=True, indent=2, ensure_ascii=True) + "\n").encode("utf-8")


# ---------------------------------------------------------------- approval

def _reject(message="Invalid external signing approval"):
    raise ReleaseError(message)


def _decode(value: str, *, limit: int) -> bytes:
    if not isinstance(value, str) or not 1 <= len(value) <= limit * 2 or not B64URL.fullmatch(value):
        _reject()
    try:
        raw = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except (ValueError, base64.binascii.Error):
        _reject()
    if not 1 <= len(raw) <= limit or base64.urlsafe_b64encode(raw).decode().rstrip("=") != value:
        _reject()
    return raw


def canonical(doc: dict) -> bytes:
    return json.dumps(doc, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=True, allow_nan=False).encode("utf-8")


def _strict_approval_json(raw: bytes) -> dict:
    try:
        obj = json.loads(raw.decode("utf-8"), object_pairs_hook=_no_duplicates,
                         parse_constant=lambda _v: _reject())
    except (ValueError, UnicodeError):
        _reject()
    if not isinstance(obj, dict) or set(obj) != APPROVAL_FIELDS:
        _reject()
    if canonical(obj) != raw:
        _reject("Noncanonical approval payload")
    return obj


def approval_payload(*, tag: str, commit: str, digest: str, now: int | None = None,
                     nonce: str | None = None, lifetime: int = MAX_APPROVAL_WINDOW) -> bytes:
    """Canonical approval bytes for the owner to sign (offline helper, signs nothing)."""
    _check_ids(tag, commit, digest)
    moment = int(time.time()) if now is None else now
    if nonce is None:
        import secrets

        nonce = secrets.token_hex(16)
    if (not NONCE.fullmatch(nonce) or type(lifetime) is not int
            or not 60 <= lifetime <= MAX_APPROVAL_WINDOW):
        raise ReleaseError("Invalid nonce or lifetime")
    return canonical({
        "schema_version": 1, "purpose": PURPOSE, "repository": REPOSITORY,
        "workflow": WORKFLOW, "event": EVENT, "ref": "refs/tags/" + tag,
        "source_commit": commit, "image": IMAGE, "image_digest": digest,
        "public_log_consent": True, "issued_at": moment, "expires_at": moment + lifetime,
        "nonce": nonce,
    })


def verify_approval(payload_b64: str, signature_b64: str, public_key_b64: str, *,
                    tag_ref: dict, tag: str, commit: str, digest: str,
                    now: int | None = None, check_expiry: bool = True) -> dict:
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

    fingerprint = TRUSTED_APPROVER_ED25519_PUBLIC_KEY_SHA256
    if not isinstance(fingerprint, str) or not re.fullmatch(r"[a-f0-9]{64}", fingerprint):
        _reject("No independent approval trust anchor is pinned")
    _check_ids(tag, commit, digest)
    public_key = _decode(public_key_b64, limit=32)
    signature = _decode(signature_b64, limit=64)
    if len(public_key) != 32 or len(signature) != 64:
        _reject()
    if hashlib.sha256(public_key).hexdigest() != fingerprint:
        _reject("Untrusted approval key")
    raw = _decode(payload_b64, limit=4096)
    try:
        Ed25519PublicKey.from_public_bytes(public_key).verify(signature, DOMAIN + raw)
    except (ValueError, InvalidSignature):
        _reject("Invalid external approval signature")
    doc = _strict_approval_json(raw)
    if type(doc["schema_version"]) is not int or doc["schema_version"] != 1:
        _reject()
    if (doc["purpose"] != PURPOSE or doc["repository"] != REPOSITORY
            or doc["workflow"] != WORKFLOW or doc["event"] != EVENT
            or doc["ref"] != "refs/tags/" + tag
            or doc["source_commit"] != commit
            or doc["image"] != IMAGE
            or doc["image_digest"] != digest
            or doc["public_log_consent"] is not True
            or not isinstance(doc["nonce"], str) or not NONCE.fullmatch(doc["nonce"])):
        _reject("Approval scope does not match the requested operation")
    issued, expires = doc["issued_at"], doc["expires_at"]
    moment = int(time.time()) if now is None else now
    if (type(issued) is not int or type(expires) is not int or type(moment) is not int
            or expires <= issued or expires - issued > MAX_APPROVAL_WINDOW
            or (check_expiry and (issued > moment + 60 or moment >= expires))):
        _reject("Approval expired or outside allowed time window")
    check_tag_ref(tag_ref, tag=tag, commit=commit)
    return doc


def check_tag_ref(tag_ref, *, tag: str, commit: str) -> None:
    """The GitHub API view of the tag must be a lightweight tag on exactly ``commit``.

    (A local ``git cat-file`` after actions/checkout always sees a lightweight tag.)
    """
    if (not isinstance(tag_ref, dict) or tag_ref.get("ref") != "refs/tags/" + tag
            or not isinstance(tag_ref.get("object"), dict)
            or tag_ref["object"].get("type") != "commit"
            or tag_ref["object"].get("sha") != commit):
        _reject("Current GitHub tag is not a lightweight tag on the approved commit")


# ---------------------------------------------------------------- signature

class SigstoreVerifier:
    """Offline `sigstore verify github`; identity is bound to this workflow."""

    def __init__(self, *, timeout: int = 50):
        self.timeout = timeout

    def verify(self, manifest: bytes, bundle: bytes, *, tag: str, commit: str) -> None:
        if not manifest or not bundle or len(bundle) > 256 * 1024:
            raise ReleaseError("Missing or oversized signed material")
        identity = f"https://github.com/{REPOSITORY}/{WORKFLOW}@refs/tags/{tag}"
        with tempfile.TemporaryDirectory(prefix="dashboard-sig-") as directory:
            path = Path(directory) / "manifest.json"
            bundle_path = Path(directory) / "bundle.sigstore.json"
            path.write_bytes(manifest)
            bundle_path.write_bytes(bundle)
            args = [sys.executable, "-m", "sigstore", "verify", "github", "--offline",
                    "--bundle", str(bundle_path), "--cert-identity", identity,
                    "--repository", REPOSITORY, "--sha", commit,
                    "--ref", "refs/tags/" + tag, "--trigger", EVENT, str(path)]
            try:
                proc = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                      stderr=subprocess.DEVNULL, timeout=self.timeout, check=False)
            except (OSError, subprocess.TimeoutExpired) as exc:
                raise ReleaseError("Sigstore verification unavailable") from exc
            if proc.returncode != 0:
                raise ReleaseError("Sigstore verification failed")


def verify_signed(manifest: bytes, bundle: bytes, root: Path, *, tag: str, commit: str,
                  digest: str, verifier=None) -> None:
    # The signed bytes must equal the manifest we would build ourselves.
    expected = build_manifest(root, tag=tag, source_commit=commit, digest=digest)
    if manifest != expected:
        raise ReleaseError("Signed manifest differs from the expected manifest")
    (verifier if verifier is not None else SigstoreVerifier()).verify(
        manifest, bundle, tag=tag, commit=commit)
