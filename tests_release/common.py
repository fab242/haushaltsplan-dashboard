"""Shared fixtures for the offline release tests (stdlib unittest + cryptography only)."""
from __future__ import annotations

import base64
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from release_tools import lib

COMMIT = "a" * 40
TAG = "v1.2.3"
VERSION = "1.2.3"
NOW = 1_800_000_000


def b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def sha(raw: bytes) -> str:
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def dumps(doc) -> bytes:
    return json.dumps(doc, sort_keys=True).encode()


def make_root(directory: str, version: str = VERSION) -> Path:
    root = Path(directory)
    write_versions(root, version)
    return root


def write_versions(root: Path, version: str, lock_version: str | None = None) -> None:
    lock_version = version if lock_version is None else lock_version
    (root / "package.json").write_text(json.dumps({"name": "haushaltsplan-dashboard", "version": version}))
    (root / "package-lock.json").write_text(json.dumps({
        "name": "haushaltsplan-dashboard", "version": lock_version, "lockfileVersion": 3,
        "packages": {"": {"name": "haushaltsplan-dashboard", "version": lock_version}}}))


def image_docs(*, commit=COMMIT, version=VERSION, arch="amd64", os_="linux", labels=None,
               index=False, extra_index_entries=(), config_extra=None):
    """Registry documents for a synthetic image; returns dict like registry.fetch()."""
    lab = {lib.LABEL_REVISION: commit, lib.LABEL_VERSION: version, lib.LABEL_SOURCE: lib.SOURCE_URL}
    if labels is not None:
        lab = labels
    cfg = {"architecture": arch, "os": os_, "config": {"Labels": lab}, "rootfs": {"type": "layers"}}
    cfg.update(config_extra or {})
    config = dumps(cfg)
    manifest = dumps({
        "schemaVersion": 2, "mediaType": lib.OCI_MANIFEST,
        "config": {"mediaType": "application/vnd.oci.image.config.v1+json",
                   "digest": sha(config), "size": len(config)},
        "layers": [{"mediaType": "application/vnd.oci.image.layer.v1.tar+gzip",
                    "digest": "sha256:" + "b" * 64, "size": 10}],
    })
    if not index:
        return {"digest": sha(manifest), "top": manifest, "child": None, "config": config}
    entries = [{"mediaType": lib.OCI_MANIFEST, "digest": sha(manifest), "size": len(manifest),
                "platform": {"architecture": "amd64", "os": "linux"}}]
    entries.extend(extra_index_entries)
    top = dumps({"schemaVersion": 2, "mediaType": lib.OCI_INDEX, "manifests": entries})
    return {"digest": sha(top), "top": top, "child": manifest, "config": config}


def tag_ref(**over) -> dict:
    ref = {"ref": "refs/tags/" + TAG, "object": {"type": "commit", "sha": COMMIT}}
    ref.update(over)
    return ref


class Approver:
    """In-test Ed25519 approver; its fingerprint is patched in as the trust anchor."""

    def __init__(self):
        self.key = Ed25519PrivateKey.generate()
        self.public = self.key.public_key().public_bytes(
            serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        self.fingerprint = hashlib.sha256(self.public).hexdigest()

    def payload(self, digest: str, **over) -> dict:
        doc = json.loads(lib.approval_payload(tag=TAG, commit=COMMIT, digest=digest,
                                              now=NOW - 30, nonce="0123456789abcdef" * 2))
        doc.update(over)
        return doc

    def sign(self, doc: dict, *, raw: bytes | None = None, domain: bytes = lib.DOMAIN):
        raw = raw if raw is not None else lib.canonical(doc)
        return b64(raw), b64(self.key.sign(domain + raw)), b64(self.public)


class ReleaseCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = make_root(tmp.name)
        self.docs = image_docs()
        self.digest = self.docs["digest"]
        self.approver = Approver()
        patcher = mock.patch.object(lib, "TRUSTED_APPROVER_ED25519_PUBLIC_KEY_SHA256",
                                    self.approver.fingerprint)
        patcher.start()
        self.addCleanup(patcher.stop)

    def verify(self, triple, **over):
        args = dict(tag_ref=tag_ref(), tag=TAG, commit=COMMIT, digest=self.digest, now=NOW)
        args.update(over)
        return lib.verify_approval(*triple, **args)
