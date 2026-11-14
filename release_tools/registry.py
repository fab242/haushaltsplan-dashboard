"""Read-only GHCR access for the PRIVATE Haushaltsplan-Dashboard image (stdlib only).

Only GET requests, only ``ghcr.io`` plus the single blob redirect host GHCR uses, strict
size caps and short timeouts. Nothing is trusted because of the transport: every
document is bound by SHA-256 in ``lib.verify_image_documents``.

The package is private, so a read credential is required: the short-lived job token
(``packages: read``) is taken from the environment variable ``GHCR_READ_TOKEN`` and is only
ever sent to ``https://ghcr.io/token`` to obtain a pull-scoped registry token. It is never
printed, never part of an error message and never forwarded to the blob redirect host.
"""
from __future__ import annotations

import base64
import json
import os
import urllib.error
import urllib.parse
import urllib.request

from release_tools import lib

REGISTRY = "https://ghcr.io"
REPO_PATH = "fab242/haushaltsplan-dashboard"
BLOB_REDIRECT_HOSTS = frozenset({"pkg-containers.githubusercontent.com"})
ACCEPT = ", ".join((lib.OCI_INDEX, lib.DOCKER_LIST, lib.OCI_MANIFEST, lib.DOCKER_MANIFEST))
TIMEOUT = 20


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: D401 - urllib hook
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def _get(url: str, *, headers: dict, limit: int) -> tuple[int, dict, bytes]:
    parts = urllib.parse.urlsplit(url)
    host = parts.hostname or ""
    if parts.scheme != "https" or (host != "ghcr.io" and host not in BLOB_REDIRECT_HOSTS):
        raise lib.ReleaseError("Registry host not allowed")
    request = urllib.request.Request(url, headers=headers, method="GET")
    try:
        response = _OPENER.open(request, timeout=TIMEOUT)
    except urllib.error.HTTPError as exc:
        if exc.code in (301, 302, 303, 307, 308):
            return exc.code, dict(exc.headers), b""
        raise lib.ReleaseError(f"Registry request failed (HTTP {exc.code})") from None
    except (urllib.error.URLError, OSError, ValueError) as exc:
        raise lib.ReleaseError("Registry unreachable") from exc
    with response:
        body = response.read(limit + 1)
        if len(body) > limit:
            raise lib.ReleaseError("Registry response too large")
        return response.status, dict(response.headers), body


def _credential() -> str:
    credential = os.environ.get("GHCR_READ_TOKEN", "")
    if not isinstance(credential, str) or not 20 <= len(credential) <= 4096 or any(
            c.isspace() for c in credential):
        raise lib.ReleaseError("Registry read credential missing (private package)")
    return credential


def _token() -> str:
    user = os.environ.get("GITHUB_ACTOR", "") or "github-actions"
    basic = base64.b64encode(f"{user}:{_credential()}".encode("utf-8")).decode("ascii")
    query = urllib.parse.urlencode({"scope": f"repository:{REPO_PATH}:pull", "service": "ghcr.io"})
    status, _headers, body = _get(f"{REGISTRY}/token?{query}",
                                  headers={"Authorization": f"Basic {basic}"}, limit=16 * 1024)
    if status != 200:
        raise lib.ReleaseError("Registry token unavailable")
    try:
        token = json.loads(body.decode("utf-8")).get("token")
    except (UnicodeError, ValueError, AttributeError) as exc:
        raise lib.ReleaseError("Invalid registry token response") from exc
    if not isinstance(token, str) or not 1 <= len(token) <= 8192:
        raise lib.ReleaseError("Invalid registry token response")
    return token


def _manifest(token: str, reference: str) -> bytes:
    url = f"{REGISTRY}/v2/{REPO_PATH}/manifests/{urllib.parse.quote(reference, safe=':')}"
    status, _h, body = _get(url, headers={"Authorization": f"Bearer {token}", "Accept": ACCEPT},
                            limit=lib.MAX_MANIFEST)
    if status != 200:
        raise lib.ReleaseError("Image manifest unavailable")
    return body


def _blob(token: str, digest: str, limit: int) -> bytes:
    url = f"{REGISTRY}/v2/{REPO_PATH}/blobs/{digest}"
    status, headers, body = _get(url, headers={"Authorization": f"Bearer {token}"}, limit=limit)
    if status in (301, 302, 303, 307, 308):
        location = headers.get("Location") or headers.get("location") or ""
        target = urllib.parse.urlsplit(location)
        if target.scheme != "https" or (target.hostname or "") not in BLOB_REDIRECT_HOSTS:
            raise lib.ReleaseError("Unexpected blob redirect")
        # The redirect target is pre-signed; never forward the registry token.
        status, _h, body = _get(location, headers={}, limit=limit)
    if status != 200 or lib.sha256_digest(body) != digest:
        raise lib.ReleaseError("Image blob unavailable or digest mismatch")
    return body


def fetch(reference: str) -> dict:
    """Fetch the documents for ``reference`` (a digest or a version tag).

    Returns ``{"digest", "top", "child", "config"}``; ``child`` is None for a plain image
    manifest. The caller must still run ``lib.verify_image_documents``.
    """
    if not isinstance(reference, str) or not (
            lib.DIGEST.fullmatch(reference) or lib.TAG.fullmatch("v" + reference)):
        raise lib.ReleaseError("Invalid image reference")
    token = _token()
    top = _manifest(token, reference)
    digest = lib.sha256_digest(top)
    if lib.DIGEST.fullmatch(reference) and digest != reference:
        raise lib.ReleaseError("Registry returned a different manifest than requested")
    kind = lib.load_json(top, limit=lib.MAX_MANIFEST).get("mediaType")
    child = None
    manifest_raw = top
    if kind in lib._INDEXES:
        child = _manifest(token, lib.select_platform_manifest(top))
        manifest_raw = child
    descriptor = lib.load_json(manifest_raw, limit=lib.MAX_MANIFEST).get("config")
    if not isinstance(descriptor, dict) or not lib.DIGEST.fullmatch(str(descriptor.get("digest", ""))):
        raise lib.ReleaseError("Unexpected image manifest")
    config = _blob(token, descriptor["digest"], lib.MAX_CONFIG)
    return {"digest": digest, "top": top, "child": child, "config": config}


def verified_image(reference: str, *, commit: str, version: str, fetcher=None) -> str:
    """Fetch and fully verify; return the image digest."""
    docs = (fetcher or fetch)(reference)
    lib.verify_image_documents(docs["top"], docs["config"], digest=docs["digest"],
                               commit=commit, version=version, child=docs["child"])
    if lib.DIGEST.fullmatch(reference) and docs["digest"] != reference:
        raise lib.ReleaseError("Registry returned a different manifest than requested")
    return docs["digest"]
