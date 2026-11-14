"""Static guards for the release and build workflows, the Dockerfile and the signer lock."""
import re
import tempfile
import unittest
from pathlib import Path

from release_tools import lib, wheelhouse

ROOT = Path(__file__).resolve().parents[1]
WF = ROOT / ".github/workflows"
RELEASE = (WF / "release.yml").read_text()
CANDIDATE = (WF / "release-candidate.yml").read_text()
CHECKS = (WF / "release-checks.yml").read_text()
CI = (WF / "ci.yml").read_text()
DOCKERFILE = (ROOT / "Dockerfile").read_text()
LOCK = (ROOT / "requirements-release-signing.lock").read_text()
ALL = {"release": RELEASE, "candidate": CANDIDATE, "checks": CHECKS}
EVERY = {p.name: p.read_text() for p in sorted(WF.glob("*.y*ml"))}


def jobs(text):
    body = text.split("\njobs:\n", 1)[1]
    parts = re.split(r"(?m)^  ([a-z0-9-]+):\n", body)
    return dict(zip(parts[1::2], parts[2::2]))


def triggers(text):
    head = text.split("\njobs:\n", 1)[0]
    block = head.split("\non:\n", 1)[1].split("\npermissions:", 1)[0]
    return re.findall(r"(?m)^  ([a-z_]+):", block)


def run_blocks(text):
    return re.findall(r"(?ms)^\s+run: \|\n(.*?)(?=^\s+- name:|^  [a-z0-9-]+:\n|\Z)", text)


class CommonWorkflowTests(unittest.TestCase):
    def test_actions_pinned_to_full_shas(self):
        for name, text in ALL.items():
            uses = re.findall(r"(?m)^\s+(?:- )?uses: (\S+)", text)
            self.assertTrue(uses, name)
            for ref in uses:
                with self.subTest(name=name, ref=ref):
                    self.assertRegex(ref, r"^[\w./-]+@[0-9a-f]{40}$")

    def test_checkout_never_persists_credentials(self):
        for name, text in ALL.items():
            with self.subTest(name):
                self.assertEqual(text.count("actions/checkout@"), text.count("persist-credentials: false"))

    def test_no_expressions_inside_shell(self):
        for name, text in ALL.items():
            for block in run_blocks(text):
                with self.subTest(name=name):
                    self.assertNotIn("${{", block)
            for line in re.findall(r"(?m)^\s+run: (?!\|)(.*)$", text):
                with self.subTest(name=name, line=line[:40]):
                    self.assertNotIn("${{", line)

    def test_no_secrets_and_no_latest_tag_anywhere(self):
        for name, text in ALL.items():
            with self.subTest(name):
                self.assertNotIn("secrets.", text)
                code = "\n".join(l for l in text.splitlines() if not l.lstrip().startswith("#"))
                self.assertNotIn(":latest", code)


class CiWorkflowTests(unittest.TestCase):
    def test_ci_never_publishes(self):
        self.assertIn("\npermissions:\n  contents: read\n", CI)
        for forbidden in ("packages:", "docker login", "docker push", "ghcr.io", "id-token"):
            self.assertNotIn(forbidden, CI)

    def test_old_unsigned_publishing_paths_are_gone(self):
        self.assertEqual(sorted(EVERY), ["ci.yml", "release-candidate.yml", "release-checks.yml",
                                         "release.yml"])
        for name, text in EVERY.items():
            with self.subTest(name):
                self.assertNotIn("release-v", text)
                self.assertNotIn("gh release create", text)
                self.assertNotIn("\n  create:", text)
                self.assertNotIn("type=raw,value=latest", text)
                self.assertNotIn("docker/build-push-action", text)


class CandidateWorkflowTests(unittest.TestCase):
    GUARD = "inputs.push_ack == format('AUTHORIZE_DASHBOARD_CANDIDATE_{0}', github.sha)"

    def test_manual_only_with_sha_bound_consent_and_tag_guard(self):
        self.assertEqual(triggers(CANDIDATE), ["workflow_dispatch"])
        self.assertIn("\npermissions: {}\n", CANDIDATE.split("\njobs:\n", 1)[0])
        for name, body in jobs(CANDIDATE).items():
            with self.subTest(name):
                self.assertIn(self.GUARD, body)
                self.assertIn("github.ref_type == 'tag'", body)
                self.assertIn("github.repository == 'fab242/haushaltsplan-dashboard'", body)
                self.assertIn("timeout-minutes", body)
        for name in ("logic", "push"):
            body = jobs(CANDIDATE)[name]
            self.assertIn('[[ "$PUSH_ACK" == "AUTHORIZE_DASHBOARD_CANDIDATE_$GITHUB_SHA" ]] || exit 1', body)
            self.assertIn("release_tools.cli check-tag --tag", body)
            # tag type is checked via the GitHub API (a local checkout always sees a lightweight tag)
            self.assertIn("git/ref/tags/$GITHUB_REF_NAME", body)
            self.assertIn("release_tools.cli check-tag-ref", body)
        self.assertNotIn("git cat-file", CANDIDATE)

    def test_job_chain_and_scopes(self):
        parts = jobs(CANDIDATE)
        self.assertEqual(list(parts), ["logic", "push", "e2e", "report"])
        self.assertNotIn("id-token", CANDIDATE)
        self.assertEqual(re.findall(r"(?m)^\s+([a-z-]+): write", CANDIDATE), ["packages"])
        self.assertIn("packages: write", parts["push"])
        self.assertIn("needs.logic.result == 'success'", parts["push"])
        self.assertIn("needs.push.result == 'success'", parts["e2e"])
        self.assertIn("needs.e2e.result == 'success'", parts["report"])

    def test_push_job_runs_no_third_party_code_on_the_runner(self):
        push = jobs(CANDIDATE)["push"]
        for forbidden in ("pip ", "apt-get", "npm ", "setup-node", "docker run",
                          "docker pull", "uses: docker/", "postgres"):
            self.assertNotIn(forbidden, push)
        self.assertEqual(push.count("docker push "), 1)
        self.assertIn('docker push "ghcr.io/fab242/haushaltsplan-dashboard:$VERSION"', push)
        self.assertIn("--provenance=false --sbom=false", push)
        self.assertIn('--label "org.opencontainers.image.revision=$GITHUB_SHA"', push)
        self.assertIn('--label "org.opencontainers.image.version=$VERSION"', push)
        order = [push.index(m) for m in ("docker buildx build", "docker login", "docker push",
                                         "docker logout ghcr.io", "image-evidence")]
        self.assertEqual(order, sorted(order))
        self.assertIn("--password-stdin", push)
        self.assertIn("GHCR_TOKEN: ${{ github.token }}", push)

    def test_tests_run_read_only_on_the_exact_digest_and_report_rechecks(self):
        e2e, report = jobs(CANDIDATE)["e2e"], jobs(CANDIDATE)["report"]
        for body in (e2e, report):
            self.assertNotIn(": write", body)
            self.assertIn("      packages: read\n", body)
            self.assertNotIn("docker push", body)
            self.assertIn('[[ "$CANDIDATE_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]] || exit 1', body)
        self.assertIn('docker pull "ghcr.io/fab242/haushaltsplan-dashboard@$CANDIDATE_DIGEST"', e2e)
        self.assertIn("docker logout ghcr.io", e2e)
        self.assertIn("/api/health", e2e)
        self.assertNotIn("docker login", report)
        self.assertIn('--expect-digest "$CANDIDATE_DIGEST"', report)
        self.assertIn("GITHUB_STEP_SUMMARY", report)
        self.assertNotIn("GITHUB_STEP_SUMMARY", jobs(CANDIDATE)["push"])

    def test_logic_job_runs_the_node_suite_without_write_scope(self):
        logic = jobs(CANDIDATE)["logic"]
        self.assertIn("npm test", logic)
        self.assertNotIn("packages:", logic)
        self.assertNotIn(": write", logic)


class ReleaseWorkflowTests(unittest.TestCase):
    def test_only_manual_dispatch_and_empty_default_permissions(self):
        self.assertEqual(triggers(RELEASE), ["workflow_dispatch"])
        self.assertIn("\npermissions: {}\n", RELEASE.split("\njobs:\n", 1)[0])

    def test_identity_constants_agree(self):
        self.assertTrue((ROOT / lib.WORKFLOW).is_file())
        self.assertTrue((ROOT / lib.CANDIDATE_WORKFLOW).is_file())
        self.assertEqual((lib.REPOSITORY, lib.EVENT), ("fab242/haushaltsplan-dashboard", "workflow_dispatch"))

    def test_oidc_only_in_sign_job_and_no_write_scopes(self):
        parts = jobs(RELEASE)
        self.assertEqual(list(parts), ["authorize", "sign", "verify"])
        self.assertEqual(RELEASE.count("id-token: write"), 1)
        self.assertIn("id-token: write", parts["sign"])
        self.assertEqual(re.findall(r"(?m)^\s+([a-z-]+): write", RELEASE), ["id-token"])
        self.assertEqual(RELEASE.count("      packages: read\n"), 3)
        self.assertEqual(RELEASE.count("-m sigstore sign"), 1)
        for name in ("authorize", "verify"):
            self.assertNotIn("id-token", parts[name])
            self.assertNotIn("sigstore sign", parts[name])
        for forbidden in ("gh release", "gh api", "-X POST", "--request", "git push", "git tag",
                          "docker push", "docker login", "packages: write", "contents: write"):
            self.assertNotIn(forbidden, RELEASE)

    def test_every_job_is_guarded(self):
        parts = jobs(RELEASE)
        for name, body in parts.items():
            with self.subTest(name):
                self.assertIn("inputs.public_log_ack == 'I_AUTHORIZE_PUBLIC_SIGSTORE_LOG'", body)
                self.assertIn("github.ref_type == 'tag'", body)
                self.assertIn("github.repository == 'fab242/haushaltsplan-dashboard'", body)
                self.assertIn("timeout-minutes", body)
                self.assertIn('[[ "$RELEASE_IMAGE_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]] || exit 1', body)
                self.assertEqual(body.count("git/ref/tags/$GITHUB_REF_NAME"), 1)
        self.assertIn("needs.authorize.result == 'success'", parts["sign"])
        self.assertIn("needs.sign.result == 'success'", parts["verify"])

    def test_sign_job_repeats_all_checks_before_signing(self):
        sign = jobs(RELEASE)["sign"]
        order = [sign.index(m) for m in ("check-wheelhouse", "verify-approval", "prepare-manifest",
                                         "cmp --silent preflight/release-manifest.json", "sigstore sign")]
        self.assertEqual(order, sorted(order))
        self.assertNotIn("--no-expiry-check", sign)

    def test_expiry_skip_only_in_verify(self):
        self.assertEqual(RELEASE.count("--no-expiry-check"), 1)
        self.assertIn("--no-expiry-check", jobs(RELEASE)["verify"])

    def test_artifacts_land_outside_the_code_and_are_short_lived(self):
        for path in re.findall(r"(?m)^\s+path: ([^|\s]+)$", RELEASE):
            self.assertIn(path, ("preflight", "signed-evidence"))
        self.assertEqual(RELEASE.count("upload-artifact@"), 3)
        self.assertEqual(RELEASE.count("retention-days: 1"), 2)
        self.assertEqual(RELEASE.count("retention-days: 3"), 1)

    def test_wheels_installed_offline_with_hashes_only(self):
        blocks = re.findall(r"pip install(?:[^\n]*\\\n)*[^\n]*", RELEASE + CHECKS)
        self.assertGreaterEqual(len(blocks), 4)
        for block in blocks:
            for flag in ("--no-index", "--require-hashes", "--only-binary=:all:"):
                self.assertIn(flag, block)

    def test_sigstore_sign_arguments(self):
        sign = jobs(RELEASE)["sign"]
        self.assertNotIn("--no-default-files", RELEASE)
        self.assertRegex(sign, r"-m sigstore sign \\\n\s+--bundle release-manifest\.sigstore\.json \\\n"
                               r"\s+release-manifest\.json\n")

    def test_prerelease_tags_are_refused(self):
        self.assertNotIn("(-[0-9A-Za-z]", RELEASE + CANDIDATE)
        self.assertIsNone(lib.TAG.fullmatch("v1.0.0-rc1"))


class ChecksWorkflowTests(unittest.TestCase):
    def test_pull_request_only_read_only_and_covers_inputs(self):
        self.assertEqual(triggers(CHECKS), ["pull_request"])
        self.assertIn("\npermissions:\n  contents: read\n", CHECKS)
        self.assertNotIn("id-token", CHECKS)
        for path in ("release_tools/**", "tests_release/**", "package.json", "package-lock.json",
                     "Dockerfile", "docs/RELEASE.md", ".github/workflows/ci.yml"):
            self.assertIn(f'"{path}"', CHECKS)


class DockerfileTests(unittest.TestCase):
    def test_source_label_matches_release_tooling(self):
        self.assertIn(f'org.opencontainers.image.source="{lib.SOURCE_URL}"', DOCKERFILE)


class RegistryTokenScopeTests(unittest.TestCase):
    def test_read_token_only_where_the_registry_is_queried(self):
        for name, text in (("release", RELEASE), ("candidate", CANDIDATE)):
            for step in text.split("      - name: ")[1:]:
                if "GHCR_READ_TOKEN" in step and "docker login" not in step:
                    with self.subTest(name=name, step=step.splitlines()[0][:50]):
                        self.assertIn("release_tools.cli", step)
            self.assertNotIn("sigstore sign", "".join(
                st for st in text.split("      - name: ") if "GHCR_READ_TOKEN" in st))


class SignerLockTests(unittest.TestCase):
    def test_lock_is_fully_hash_pinned_and_contains_signer_runtime(self):
        entries = wheelhouse.parse_lock(LOCK)
        self.assertEqual(len(entries), 34)
        for needed in ("sigstore", "jsonschema", "cryptography"):
            self.assertIn(needed, entries)
        self.assertEqual(entries["sigstore"][0].split("-")[1], "4.5.1")

    def test_wheelhouse_must_match_exactly(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(wheelhouse.WheelhouseError):
                wheelhouse.check_wheelhouse(LOCK, Path(directory), require_runner=False)


if __name__ == "__main__":
    unittest.main()
