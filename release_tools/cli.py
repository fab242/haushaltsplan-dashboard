"""Command line entry points used by the release workflows.

python -m release_tools.cli <check-tag|image-evidence|approval-payload|verify-approval|
                             prepare-manifest|verify-signed|check-wheelhouse>

No command signs, uploads, publishes or writes to GitHub or the registry. Registry access is
read-only GET with the job's read token (private package) and every document is bound by SHA-256.
"""
from __future__ import annotations

import argparse
import base64
import os
import sys
from pathlib import Path

from release_tools import lib, registry, wheelhouse


def _json_file(path: Path) -> dict:
    return lib.load_json(path.read_bytes())


def _verified_digest(args) -> str:
    version = lib.check_tag(args.tag, args.root)
    return registry.verified_image(args.digest, commit=args.commit, version=version)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Offline Haushaltsplan-Dashboard release tooling")
    sub = ap.add_subparsers(dest="command", required=True)

    p = sub.add_parser("check-tag")
    p.add_argument("--root", type=Path, default=Path("."))
    p.add_argument("--tag", required=True)

    p = sub.add_parser("check-tag-ref", help="GitHub tag must be lightweight on the commit")
    p.add_argument("--tag", required=True)
    p.add_argument("--commit", required=True)
    p.add_argument("--tag-ref-json", type=Path, required=True)

    p = sub.add_parser("image-evidence", help="verify the pushed image, print its digest")
    p.add_argument("--root", type=Path, default=Path("."))
    p.add_argument("--tag", required=True)
    p.add_argument("--commit", required=True)
    p.add_argument("--expect-digest", default=None,
                   help="additionally require the version tag to resolve to this digest")

    p = sub.add_parser("approval-payload", help="write canonical approval bytes for the owner to sign")
    p.add_argument("--tag", required=True)
    p.add_argument("--commit", required=True)
    p.add_argument("--digest", required=True)
    p.add_argument("--output", type=Path, required=True, help="canonical approval JSON")
    p.add_argument("--sign-input", type=Path, required=True, help="domain-separated bytes to sign")

    for name in ("verify-approval", "prepare-manifest", "verify-signed"):
        p = sub.add_parser(name)
        p.add_argument("--root", type=Path, default=Path("."))
        p.add_argument("--tag", required=True)
        p.add_argument("--commit", required=True)
        p.add_argument("--digest", required=True)
        if name == "verify-approval":
            p.add_argument("--tag-ref-json", type=Path, required=True)
            p.add_argument("--no-expiry-check", action="store_true",
                           help="only for the verify job after signing; scope and signature stay enforced")
        elif name == "prepare-manifest":
            p.add_argument("--output", type=Path, required=True)
        else:
            p.add_argument("--manifest", type=Path, required=True)
            p.add_argument("--bundle", type=Path, required=True)

    p = sub.add_parser("check-wheelhouse")
    p.add_argument("--lock", type=Path, required=True)
    p.add_argument("--wheelhouse", type=Path, required=True)

    args = ap.parse_args(argv)
    if args.command == "check-wheelhouse":
        return wheelhouse.main(["--lock", str(args.lock), "--wheelhouse", str(args.wheelhouse)])
    try:
        if args.command == "check-tag":
            print(lib.check_tag(args.tag, args.root))
        elif args.command == "check-tag-ref":
            if not lib.TAG.fullmatch(args.tag) or not lib.SHA.fullmatch(args.commit):
                raise lib.ReleaseError("Invalid tag or commit")
            lib.check_tag_ref(_json_file(args.tag_ref_json), tag=args.tag, commit=args.commit)
            print("GitHub tag is lightweight on the expected commit")
        elif args.command == "image-evidence":
            version = lib.check_tag(args.tag, args.root)
            if not isinstance(args.commit, str) or not lib.SHA.fullmatch(args.commit):
                raise lib.ReleaseError("Invalid commit")
            digest = registry.verified_image(version, commit=args.commit, version=version)
            if args.expect_digest is not None and digest != args.expect_digest:
                raise lib.ReleaseError("Version tag no longer resolves to the tested digest")
            print(digest)
        elif args.command == "approval-payload":
            raw = lib.approval_payload(tag=args.tag, commit=args.commit, digest=args.digest)
            args.output.write_bytes(raw)
            args.sign_input.write_bytes(lib.DOMAIN + raw)
            print(base64.urlsafe_b64encode(raw).decode().rstrip("="))
        elif args.command == "verify-approval":
            digest = _verified_digest(args)
            lib.verify_approval(
                os.environ.get("RELEASE_APPROVAL_PAYLOAD_B64", ""),
                os.environ.get("RELEASE_APPROVAL_SIGNATURE_B64", ""),
                os.environ.get("RELEASE_APPROVAL_PUBLIC_KEY_B64", ""),
                tag_ref=_json_file(args.tag_ref_json), tag=args.tag, commit=args.commit,
                digest=digest, check_expiry=not args.no_expiry_check)
            print("External Ed25519 approval and registry image verified; nothing was signed")
        elif args.command == "prepare-manifest":
            digest = _verified_digest(args)
            args.output.write_bytes(lib.build_manifest(args.root, tag=args.tag,
                                                       source_commit=args.commit, digest=digest))
            print("Manifest structurally valid; NOT signed")
        else:
            digest = _verified_digest(args)
            lib.verify_signed(args.manifest.read_bytes(), args.bundle.read_bytes(), args.root,
                              tag=args.tag, commit=args.commit, digest=digest)
            print("Signature and image binding verified; NOT published")
        return 0
    except (lib.ReleaseError, OSError, ValueError, KeyError) as exc:
        print(f"{args.command} DENIED (no GitHub action taken): {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
