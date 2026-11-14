"""Offline tests: tag/version, registry document binding, manifest, approval, signed check."""
import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

from release_tools import cli, lib, registry
from tests_release import common
from tests_release.common import COMMIT, NOW, TAG, VERSION, ReleaseCase, image_docs, sha, dumps


class TagTests(unittest.TestCase):
    def test_tag_must_match_version(self):
        with tempfile.TemporaryDirectory() as d:
            root = common.make_root(d)
            self.assertEqual(lib.check_tag(TAG, root), VERSION)
            for bad in ("v1.2.4", "1.2.3", "v1.2.3-rc1", "v01.2.3", "v1.2.3+b", "", None):
                with self.subTest(bad=bad), self.assertRaises(lib.ReleaseError):
                    lib.check_tag(bad, root)

    def test_version_must_be_valid_and_lock_must_agree(self):
        for version, lock in (("1.2", None), ("1.2.3-rc1", None), ("", None), ("1.2.3", "1.2.4")):
            with self.subTest(version=version, lock=lock), tempfile.TemporaryDirectory() as d:
                root = Path(d)
                common.write_versions(root, version, lock)
                with self.assertRaises(lib.ReleaseError):
                    lib.app_version(root)
        with tempfile.TemporaryDirectory() as d:
            root = common.make_root(d)
            (root / "package.json").write_text('{"version": "1.2.3", "version": "1.2.3"}')
            with self.assertRaises(lib.ReleaseError):
                lib.app_version(root)
            (root / "package-lock.json").unlink()
            with self.assertRaises(lib.ReleaseError):
                lib.app_version(root)

    def test_real_repository_version_is_a_release_version(self):
        root = Path(__file__).resolve().parents[1]
        self.assertTrue(lib.TAG.fullmatch("v" + lib.app_version(root)))


class ImageDocumentTests(unittest.TestCase):
    def check(self, docs, **over):
        args = dict(digest=docs["digest"], commit=COMMIT, version=VERSION, child=docs["child"])
        args.update(over)
        return lib.verify_image_documents(docs["top"], docs["config"], **args)

    def test_single_manifest_and_single_platform_index_are_accepted(self):
        self.assertEqual(self.check(image_docs()), "linux/amd64")
        self.assertEqual(self.check(image_docs(index=True)), "linux/amd64")

    def test_attestation_entries_are_tolerated(self):
        att = {"mediaType": lib.OCI_MANIFEST, "digest": "sha256:" + "c" * 64, "size": 5,
               "platform": {"architecture": "unknown", "os": "unknown"},
               "annotations": {"vnd.docker.reference.type": "attestation-manifest"}}
        self.assertEqual(self.check(image_docs(index=True, extra_index_entries=[att])), "linux/amd64")

    def test_second_platform_or_unknown_without_annotation_is_refused(self):
        arm = {"mediaType": lib.OCI_MANIFEST, "digest": "sha256:" + "d" * 64, "size": 5,
               "platform": {"architecture": "arm64", "os": "linux"}}
        bare = {"mediaType": lib.OCI_MANIFEST, "digest": "sha256:" + "e" * 64, "size": 5,
                "platform": {"architecture": "unknown", "os": "unknown"}}
        for extra in (arm, bare):
            with self.subTest(extra=extra["platform"]), self.assertRaises(lib.ReleaseError):
                self.check(image_docs(index=True, extra_index_entries=[extra]))

    def test_digest_binding_is_enforced(self):
        docs = image_docs()
        with self.assertRaises(lib.ReleaseError):
            self.check(docs, digest="sha256:" + "0" * 64)
        with self.assertRaises(lib.ReleaseError):
            self.check(docs, child=docs["top"])  # plain manifest must not carry a child
        idx = image_docs(index=True)
        with self.assertRaises(lib.ReleaseError):
            self.check(idx, child=None)
        with self.assertRaises(lib.ReleaseError):
            self.check(idx, child=idx["child"] + b" ")
        with self.assertRaises(lib.ReleaseError):
            lib.verify_image_documents(docs["top"], docs["config"] + b" ", digest=docs["digest"],
                                       commit=COMMIT, version=VERSION)

    def test_platform_and_labels_are_enforced(self):
        bad = [
            image_docs(arch="arm64"), image_docs(os_="windows"),
            image_docs(config_extra={"variant": "v8"}),
            image_docs(commit="b" * 40), image_docs(version="1.2.4"),
            image_docs(labels={lib.LABEL_REVISION: COMMIT, lib.LABEL_VERSION: VERSION}),
            image_docs(labels={lib.LABEL_REVISION: COMMIT, lib.LABEL_VERSION: VERSION,
                               lib.LABEL_SOURCE: "https://github.com/evil/haushaltsplan-dashboard"}),
        ]
        for docs in bad:
            with self.subTest(), self.assertRaises(lib.ReleaseError):
                self.check(docs)

    def test_unexpected_media_types_are_refused(self):
        for kind in ("application/vnd.docker.distribution.manifest.v1+json", None, "text/plain"):
            manifest = dumps({"schemaVersion": 2, "mediaType": kind, "config": {}, "layers": []})
            with self.subTest(kind=kind), self.assertRaises(lib.ReleaseError):
                lib.verify_image_documents(manifest, b"{}", digest=sha(manifest),
                                           commit=COMMIT, version=VERSION)

    def test_duplicate_keys_and_oversize_are_refused(self):
        dup = b'{"schemaVersion":2,"schemaVersion":2}'
        with self.assertRaises(lib.ReleaseError):
            lib.verify_image_documents(dup, b"{}", digest=sha(dup), commit=COMMIT, version=VERSION)
        big = b" " * (lib.MAX_MANIFEST + 1)
        with self.assertRaises(lib.ReleaseError):
            lib.verify_image_documents(big, b"{}", digest=sha(big), commit=COMMIT, version=VERSION)


class ManifestTests(ReleaseCase):
    def test_manifest_matches_contract_and_golden(self):
        raw = lib.build_manifest(self.root, tag=TAG, source_commit=COMMIT, digest=self.digest)
        doc = json.loads(raw)
        self.assertEqual(doc, {
            "schema_version": 1, "project_id": "haushaltsplan-dashboard",
            "source_repository": "fab242/haushaltsplan-dashboard", "source_commit": COMMIT,
            "version": VERSION, "target": "unraid_container",
            "artifact": {"type": "oci_image", "image": "ghcr.io/fab242/haushaltsplan-dashboard",
                         "digest": self.digest},
            "signature": {"type": "sigstore_bundle", "artifact": "release-manifest.sigstore.json"},
            "compatibility": {"min_unraid_version": "7.3.0"},
            "activation": {"restart_required": True, "reload_required": False},
            "rollback": {"supported": False, "requires_backup": True},
        })
        self.assertTrue(raw.endswith(b"}\n"))
        self.assertEqual(raw, lib.build_manifest(self.root, tag=TAG, source_commit=COMMIT,
                                                 digest=self.digest))

    def test_manifest_rejects_bad_inputs(self):
        for over in ({"tag": "v1.2.4"}, {"source_commit": "A" * 40}, {"digest": "sha256:xyz"},
                     {"digest": "sha512:" + "a" * 128}):
            args = dict(tag=TAG, source_commit=COMMIT, digest=self.digest)
            args.update(over)
            with self.subTest(over=over), self.assertRaises(lib.ReleaseError):
                lib.build_manifest(self.root, **args)

    def test_schema_rejects_contract_violations(self):
        doc = json.loads(lib.build_manifest(self.root, tag=TAG, source_commit=COMMIT,
                                            digest=self.digest))
        for mutate in (lambda d: d["compatibility"].pop("min_unraid_version"),
                       lambda d: d["rollback"].__setitem__("supported", True),
                       lambda d: d.__setitem__("artifact", {"type": "release_asset"}),
                       lambda d: d.__setitem__("extra", 1)):
            bad = json.loads(json.dumps(doc))
            mutate(bad)
            with self.subTest(), self.assertRaises(lib.ReleaseError):
                lib.validate_schema(bad)


class ApprovalTests(ReleaseCase):
    def test_valid_approval_passes(self):
        doc = self.verify(self.approver.sign(self.approver.payload(self.digest)))
        self.assertEqual(doc["image_digest"], self.digest)

    def test_fails_closed_without_pinned_anchor(self):
        with mock.patch.object(lib, "TRUSTED_APPROVER_ED25519_PUBLIC_KEY_SHA256", ""):
            with self.assertRaisesRegex(lib.ReleaseError, "trust anchor"):
                self.verify(self.approver.sign(self.approver.payload(self.digest)))

    def test_repository_anchor_is_pinned_to_owner_approver_key(self):
        source = Path(lib.__file__).read_text(encoding="utf-8")
        self.assertEqual(source.count('\nTRUSTED_APPROVER_ED25519_PUBLIC_KEY_SHA256 = "f24125d2c0e4cc744b293690f9223664d97496c3336824b783e93bc1c36c2162"\n'), 1)
        self.assertRegex(lib.TRUSTED_APPROVER_ED25519_PUBLIC_KEY_SHA256, r"^[a-f0-9]{64}$")
        # approvals stay repo-bound through their own domain, never another project's
        self.assertTrue(lib.DOMAIN.startswith(b"HAUSHALTSPLAN-DASHBOARD-"))
        for other in (b"DELIVERY", b"ALIGNER", b"SPOTIFY"):
            self.assertNotIn(other, lib.DOMAIN)


    def test_foreign_key_or_domain_is_refused(self):
        other = common.Approver()
        with self.assertRaisesRegex(lib.ReleaseError, "Untrusted"):
            self.verify(other.sign(other.payload(self.digest)))
        with self.assertRaisesRegex(lib.ReleaseError, "signature"):
            self.verify(self.approver.sign(self.approver.payload(self.digest),
                                           domain=b"DELIVERY-RELEASE-EXTERNAL-APPROVAL-V1\x00"))

    def test_scope_fields_are_bound(self):
        for over in ({"image_digest": "sha256:" + "0" * 64}, {"source_commit": "b" * 40},
                     {"ref": "refs/tags/v9.9.9"}, {"repository": "fab242/Delivery"},
                     {"workflow": lib.CANDIDATE_WORKFLOW}, {"image": "ghcr.io/evil/x"},
                     {"public_log_consent": False}, {"event": "push"}, {"purpose": "x"},
                     {"nonce": "short"}, {"schema_version": True}):
            with self.subTest(over=over), self.assertRaises(lib.ReleaseError):
                self.verify(self.approver.sign(self.approver.payload(self.digest, **over)))

    def test_digest_argument_must_match(self):
        with self.assertRaises(lib.ReleaseError):
            self.verify(self.approver.sign(self.approver.payload(self.digest)),
                        digest="sha256:" + "f" * 64)

    def test_time_window(self):
        triple = self.approver.sign(self.approver.payload(self.digest))
        with self.assertRaises(lib.ReleaseError):
            self.verify(triple, now=NOW + 900)
        self.verify(triple, now=NOW + 900, check_expiry=False)  # verify job only
        with self.assertRaises(lib.ReleaseError):
            self.verify(self.approver.sign(self.approver.payload(
                self.digest, issued_at=NOW, expires_at=NOW + 901)), check_expiry=False)

    def test_noncanonical_extra_or_missing_fields_are_refused(self):
        doc = self.approver.payload(self.digest)
        pretty = json.dumps(doc, indent=1).encode()
        with self.assertRaises(lib.ReleaseError):
            self.verify(self.approver.sign(doc, raw=pretty))
        for mutate in (lambda d: d.__setitem__("extra", 1), lambda d: d.pop("nonce")):
            bad = dict(doc)
            mutate(bad)
            with self.subTest(), self.assertRaises(lib.ReleaseError):
                self.verify(self.approver.sign(bad))

    def test_tag_must_be_lightweight_on_the_commit(self):
        triple = self.approver.sign(self.approver.payload(self.digest))
        for ref in (common.tag_ref(object={"type": "tag", "sha": COMMIT}),
                    common.tag_ref(object={"type": "commit", "sha": "b" * 40}),
                    common.tag_ref(ref="refs/tags/v0.0.1"), None):
            with self.subTest(ref=ref), self.assertRaises(lib.ReleaseError):
                self.verify(triple, tag_ref=ref)

    def test_payload_helper_validates_and_is_canonical(self):
        raw = lib.approval_payload(tag=TAG, commit=COMMIT, digest=self.digest, now=NOW,
                                   nonce="ab" * 16)
        self.assertEqual(lib.canonical(json.loads(raw)), raw)
        self.assertEqual(json.loads(raw)["expires_at"] - json.loads(raw)["issued_at"], 900)
        for over in ({"nonce": "XYZ"}, {"lifetime": 901}, {"lifetime": 10}, {"digest": "sha256:1"}):
            args = dict(tag=TAG, commit=COMMIT, digest=self.digest, now=NOW, nonce="ab" * 16)
            args.update(over)
            with self.subTest(over=over), self.assertRaises(lib.ReleaseError):
                lib.approval_payload(**args)


class SignedTests(ReleaseCase):
    class Fake:
        def __init__(self):
            self.calls = []

        def verify(self, manifest, bundle, *, tag, commit):
            self.calls.append((tag, commit))

    def test_signed_manifest_must_equal_rebuilt_manifest(self):
        raw = lib.build_manifest(self.root, tag=TAG, source_commit=COMMIT, digest=self.digest)
        fake = self.Fake()
        lib.verify_signed(raw, b"{}", self.root, tag=TAG, commit=COMMIT, digest=self.digest,
                          verifier=fake)
        self.assertEqual(fake.calls, [(TAG, COMMIT)])
        with self.assertRaises(lib.ReleaseError):
            lib.verify_signed(raw.replace(b"7.3.0", b"7.0.0"), b"{}", self.root, tag=TAG,
                              commit=COMMIT, digest=self.digest, verifier=fake)

    def test_sigstore_identity_arguments(self):
        seen = {}

        def fake_run(args, **kwargs):
            seen["args"] = args
            return mock.Mock(returncode=0)

        with mock.patch.object(lib.subprocess, "run", fake_run):
            lib.SigstoreVerifier().verify(b"{}", b"{}", tag=TAG, commit=COMMIT)
        args = seen["args"]
        self.assertIn("https://github.com/fab242/haushaltsplan-dashboard/.github/workflows/"
                      "release.yml@refs/tags/v1.2.3", args)
        for flag, value in (("--repository", lib.REPOSITORY), ("--sha", COMMIT),
                            ("--ref", "refs/tags/" + TAG), ("--trigger", "workflow_dispatch")):
            self.assertEqual(args[args.index(flag) + 1], value)
        self.assertIn("--offline", args)
        with mock.patch.object(lib.subprocess, "run", lambda *a, **k: mock.Mock(returncode=1)):
            with self.assertRaises(lib.ReleaseError):
                lib.SigstoreVerifier().verify(b"{}", b"{}", tag=TAG, commit=COMMIT)


class RegistryTests(unittest.TestCase):
    def test_hosts_are_restricted(self):
        for url in ("http://ghcr.io/v2/", "https://evil.example/v2/", "https://ghcr.io.evil/x",
                    "file:///etc/passwd"):
            with self.subTest(url=url), self.assertRaises(lib.ReleaseError):
                registry._get(url, headers={}, limit=10)

    def test_reference_must_be_digest_or_version(self):
        for ref in ("latest", "v1.2.3", "1.2.3-rc1", "sha256:abc", "../x"):
            with self.subTest(ref=ref), self.assertRaises(lib.ReleaseError):
                registry.fetch(ref)

    def test_verified_image_detects_substituted_manifest(self):
        docs = image_docs()
        self.assertEqual(registry.verified_image(docs["digest"], commit=COMMIT, version=VERSION,
                                                 fetcher=lambda _r: docs), docs["digest"])
        with self.assertRaises(lib.ReleaseError):
            registry.verified_image("sha256:" + "0" * 64, commit=COMMIT, version=VERSION,
                                    fetcher=lambda _r: docs)

    def test_blob_redirect_only_to_github_package_host_without_token(self):
        calls = []
        config = b'{"x":1}'

        def fake_get(url, *, headers, limit):
            calls.append((url, dict(headers)))
            if url.startswith("https://ghcr.io/"):
                return 307, {"Location": "https://pkg-containers.githubusercontent.com/blob?sig=1"}, b""
            return 200, {}, config

        with mock.patch.object(registry, "_get", fake_get):
            self.assertEqual(registry._blob("tok", sha(config), 100), config)
        self.assertEqual(calls[1][1], {})  # token never forwarded
        def evil_get(url, *, headers, limit):
            return 307, {"Location": "https://evil.example/blob"}, b""
        with mock.patch.object(registry, "_get", evil_get), self.assertRaises(lib.ReleaseError):
            registry._blob("tok", sha(config), 100)


class RegistryCredentialTests(unittest.TestCase):
    TOKEN = "ghs_" + "x" * 36

    def test_missing_or_malformed_credential_fails_closed_without_request(self):
        def no_get(*_a, **_k):
            raise AssertionError("no request without credential")
        for env in ({}, {"GHCR_READ_TOKEN": "short"}, {"GHCR_READ_TOKEN": "a b" * 20}):
            with self.subTest(env=list(env)), mock.patch.dict("os.environ", env, clear=True), \
                    mock.patch.object(registry, "_get", no_get), \
                    self.assertRaisesRegex(lib.ReleaseError, "credential missing"):
                registry._token()

    def test_credential_only_goes_to_the_token_endpoint_and_never_into_errors(self):
        seen = []

        def fake_get(url, *, headers, limit):
            seen.append((url, dict(headers)))
            return 200, {}, b'{"token": "registry-pull-token"}'

        env = {"GHCR_READ_TOKEN": self.TOKEN, "GITHUB_ACTOR": "fab242"}
        with mock.patch.dict("os.environ", env, clear=True), mock.patch.object(registry, "_get", fake_get):
            self.assertEqual(registry._token(), "registry-pull-token")
        url, headers = seen[0]
        self.assertTrue(url.startswith("https://ghcr.io/token?"))
        self.assertTrue(headers["Authorization"].startswith("Basic "))

        def denied(url, *, headers, limit):
            return 401, {}, b""

        with mock.patch.dict("os.environ", env, clear=True), mock.patch.object(registry, "_get", denied):
            with self.assertRaises(lib.ReleaseError) as ctx:
                registry._token()
        self.assertNotIn(self.TOKEN, str(ctx.exception))


class CliTests(ReleaseCase):
    def run_cli(self, *argv, env=None):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(registry, "fetch", lambda _r: self.docs), \
                mock.patch.dict("os.environ", env or {}, clear=False), \
                redirect_stdout(out), redirect_stderr(err):
            code = cli.main(list(argv))
        return code, out.getvalue(), err.getvalue()

    def test_full_offline_flow(self):
        base = ["--root", str(self.root), "--tag", TAG, "--commit", COMMIT, "--digest", self.digest]
        with tempfile.TemporaryDirectory() as d:
            ref = Path(d) / "ref.json"
            ref.write_text(json.dumps(common.tag_ref()))
            payload, signature, public = self.approver.sign(self.approver.payload(self.digest))
            env = {"RELEASE_APPROVAL_PAYLOAD_B64": payload, "RELEASE_APPROVAL_SIGNATURE_B64": signature,
                   "RELEASE_APPROVAL_PUBLIC_KEY_B64": public}
            with mock.patch.object(lib.time, "time", lambda: NOW):
                code, out, err = self.run_cli("verify-approval", *base, "--tag-ref-json", str(ref), env=env)
            self.assertEqual(code, 0, err)
            code, out, err = self.run_cli("verify-approval", *base, "--tag-ref-json", str(ref), env=env)
            self.assertEqual(code, 1)  # real clock: approval long expired
            self.assertNotIn(payload, err + out)
            manifest = Path(d) / "m.json"
            self.assertEqual(self.run_cli("prepare-manifest", *base, "--output", str(manifest))[0], 0)
            self.assertEqual(json.loads(manifest.read_bytes())["artifact"]["digest"], self.digest)

    def test_image_evidence_prints_digest(self):
        code, out, _ = self.run_cli("image-evidence", "--root", str(self.root), "--tag", TAG,
                                    "--commit", COMMIT)
        self.assertEqual((code, out.strip()), (0, self.digest))
        code, _, err = self.run_cli("image-evidence", "--root", str(self.root), "--tag", TAG,
                                    "--commit", "b" * 40)
        self.assertEqual(code, 1)
        self.assertIn("DENIED", err)

    def test_image_evidence_expect_digest(self):
        base = ["image-evidence", "--root", str(self.root), "--tag", TAG, "--commit", COMMIT]
        self.assertEqual(self.run_cli(*base, "--expect-digest", self.digest)[0], 0)
        code, _, err = self.run_cli(*base, "--expect-digest", "sha256:" + "0" * 64)
        self.assertEqual(code, 1)
        self.assertIn("no longer resolves", err)

    def test_check_tag_ref_command(self):
        with tempfile.TemporaryDirectory() as d:
            ref = Path(d) / "ref.json"
            ref.write_text(json.dumps(common.tag_ref()))
            self.assertEqual(self.run_cli("check-tag-ref", "--tag", TAG, "--commit", COMMIT,
                                          "--tag-ref-json", str(ref))[0], 0)
            ref.write_text(json.dumps(common.tag_ref(object={"type": "tag", "sha": COMMIT})))
            self.assertEqual(self.run_cli("check-tag-ref", "--tag", TAG, "--commit", COMMIT,
                                          "--tag-ref-json", str(ref))[0], 1)
            self.assertEqual(self.run_cli("check-tag-ref", "--tag", "latest", "--commit", COMMIT,
                                          "--tag-ref-json", str(ref))[0], 1)

    def test_approval_payload_command(self):
        with tempfile.TemporaryDirectory() as d:
            out_json, to_sign = Path(d) / "a.json", Path(d) / "s.bin"
            code, out, _ = self.run_cli("approval-payload", "--tag", TAG, "--commit", COMMIT,
                                        "--digest", self.digest, "--output", str(out_json),
                                        "--sign-input", str(to_sign))
            self.assertEqual(code, 0)
            self.assertEqual(to_sign.read_bytes(), lib.DOMAIN + out_json.read_bytes())
            self.assertEqual(common.b64(out_json.read_bytes()), out.strip())


if __name__ == "__main__":
    unittest.main()
