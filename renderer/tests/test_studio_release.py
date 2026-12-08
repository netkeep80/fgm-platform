"""Предметные origin/ZIP/rollback проверки; только синтетические пакеты и API fixtures."""

import copy
from contextlib import contextmanager
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from scripts.studio_pages import (
    ARCHITECTURE_PATH, ENGINE_PATH, ASSETS, MANIFEST, prepare_studio, read_engine_lock,
)
from scripts.studio_release import (
    ARCHIVE, BUNDLE, INDEX, REPOSITORY, REPOSITORY_ID, REQUIRED_JOBS, WORKFLOW,
    api, archive_bytes, check_ci_origin, check_current_main, check_release, check_tag,
    prepare_ci, previous, read_archive, release_snapshot, restore, retain, seal, unpack, verify_attestation,
    wait_pages_artifact,
)


def checksum(data):
    return hashlib.sha256(data).hexdigest()


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self.git("init", "--quiet", "--initial-branch=main")
        (self.repo / ARCHITECTURE_PATH).parent.mkdir(parents=True)
        (self.repo / ARCHITECTURE_PATH).write_text("1\n")
        (self.repo / ENGINE_PATH).write_text(json.dumps(read_engine_lock()))
        self.git("add", "-A")
        self.git("commit", "--quiet", "-m", "Synthetic Platform release")
        self.revision = self.git("rev-parse", "HEAD")
        self.bundle = self.root / "bundle"
        files = {name: b"synthetic" for name in ASSETS}
        files["index.html"] = '<code id="studio-version">Локальная сборка</code>'.encode()
        files["engine/fgmr-studio.wasm"] = bytes.fromhex("0061736d01000000")
        manifest = {"schema": "fgmp-studio-bundle/1",
                    "platform": {"revision": self.revision, "tree": self.git("rev-parse", "HEAD^{tree}")},
                    "engine": read_engine_lock(), "assets": {n: checksum(b) for n, b in files.items()}}
        files[MANIFEST] = json.dumps(manifest).encode()
        for name, data in files.items():
            path = self.bundle / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        self.site = self.root / "site"
        prepare_studio(self.bundle, self.site, self.revision, repo=self.repo)
        self.archive = self.root / ARCHIVE
        self.index = seal(self.site, self.archive, self.revision, repo=self.repo)
        self.data = self.archive.read_bytes()
        self.wrapper = archive_bytes({ARCHIVE: self.data})
        self.artifact_id, self.run_id, self.attempt = 71, 81, 2
        self.run = {"id": self.run_id, "run_attempt": self.attempt, "path": WORKFLOW,
                    "head_sha": self.revision, "head_branch": "main", "event": "push",
                    "status": "in_progress", "conclusion": None,
                    "repository": {"full_name": REPOSITORY, "id": REPOSITORY_ID}}
        self.artifact = {"id": self.artifact_id,
                         "name": f"platform-studio-{self.revision}-{self.attempt}",
                         "expired": False, "digest": "sha256:" + checksum(self.wrapper),
                         "size_in_bytes": len(self.wrapper),
                         "workflow_run": {"id": self.run_id, "head_sha": self.revision,
                                          "repository_id": REPOSITORY_ID, "head_repository_id": REPOSITORY_ID}}
        self.jobs = {"total_count": len(REQUIRED_JOBS), "jobs": [
            {"name": n, "run_id": self.run_id, "head_sha": self.revision,
             "status": "completed", "conclusion": "success"} for n in sorted(REQUIRED_JOBS)]}
        self.output = self.root / "prepared" / "site"

    def git(self, *args):
        return subprocess.check_output(
            ["git", "-C", str(self.repo), "-c", "user.name=Release Test",
             "-c", "user.email=release@example.invalid", "-c", "commit.gpgsign=false", *args],
            text=True, stderr=subprocess.PIPE).strip()

    def query(self, path):
        return copy.deepcopy({
            "": {"full_name": REPOSITORY, "id": REPOSITORY_ID},
            "branches/main": {"commit": {"sha": self.revision}},
            f"actions/artifacts/{self.artifact_id}": self.artifact,
            f"actions/runs/{self.run_id}": self.run,
            f"actions/runs/{self.run_id}/jobs?per_page=100": self.jobs,
        }[path])

    def test_verified_ci_origin_and_byte_preserving_package(self):
        result = prepare_ci(self.output, self.revision, self.artifact_id, self.run_id, self.attempt,
                            repo=self.repo, query=self.query, download=lambda _: self.wrapper)
        self.assertEqual(result["tree"], self.git("rev-parse", "HEAD^{tree}"))
        self.assertEqual((self.output.parent / ARCHIVE).read_bytes(), self.data)
        for name in ASSETS | {MANIFEST}:
            self.assertEqual((self.output / name).read_bytes(), (self.site / name).read_bytes())
        second = self.root / "second.zip"
        seal(self.site, second, self.revision, repo=self.repo)
        self.assertEqual(second.read_bytes(), self.data)

    def test_rejects_foreign_source_repository_even_with_valid_sha(self):
        self.run["repository"]["id"] += 1
        with self.assertRaisesRegex(ValueError, "REPOSITORY"):
            check_ci_origin(self.artifact, self.run, self.jobs, self.revision, self.run_id, self.attempt)

    def test_rejects_pr_failed_wrong_workflow_branch_sha_or_attempt(self):
        cases = {"event": "pull_request", "path": ".github/workflows/untrusted.yml",
                 "head_branch": "feature", "head_sha": "a" * 40, "run_attempt": 3,
                 "conclusion": "failure", "id": 999, "status": "queued"}
        for key, value in cases.items():
            with self.subTest(key=key):
                run = {**self.run, key: value}
                with self.assertRaisesRegex(ValueError, "RUN"):
                    check_ci_origin(self.artifact, run, self.jobs, self.revision, self.run_id, self.attempt)

    def test_rejects_expired_foreign_or_unpinned_artifact(self):
        cases = [
            {**self.artifact, "expired": True}, {**self.artifact, "name": "review-only"},
            {**self.artifact, "workflow_run": {**self.artifact["workflow_run"], "id": 99}},
            {**self.artifact, "workflow_run": {**self.artifact["workflow_run"], "head_repository_id": 1}},
            {**self.artifact, "workflow_run": {**self.artifact["workflow_run"], "head_sha": "e" * 40}},
            {**self.artifact, "digest": None}, {**self.artifact, "digest": "self-reported"},
        ]
        for case in cases:
            with self.subTest(case=case):
                with self.assertRaisesRegex(ValueError, "ARTIFACT|PROVIDER_DIGEST"):
                    check_ci_origin(case, self.run, self.jobs, self.revision, self.run_id, self.attempt)

    def test_all_required_jobs_must_be_unique_complete_successful_and_same_source(self):
        for change in ("missing", "duplicate", "failed", "skipped", "wrong-sha", "wrong-run", "truncated"):
            jobs = copy.deepcopy(self.jobs)
            if change == "missing":
                jobs["jobs"].pop()
                jobs["total_count"] -= 1
            elif change == "duplicate":
                jobs["jobs"].append(jobs["jobs"][0].copy())
                jobs["total_count"] += 1
            elif change == "truncated":
                jobs["total_count"] = 200
            else:
                key, value = {"failed": ("conclusion", "failure"), "skipped": ("conclusion", "skipped"),
                              "wrong-sha": ("head_sha", "e" * 40), "wrong-run": ("run_id", 9)}[change]
                jobs["jobs"][0][key] = value
            with self.subTest(change=change):
                with self.assertRaisesRegex(ValueError, "JOBS"):
                    check_ci_origin(self.artifact, self.run, jobs, self.revision, self.run_id, self.attempt)

    def test_partial_rerun_admits_exact_earlier_producer_bytes(self):
        self.artifact["name"] = f"platform-studio-{self.revision}-1"
        producer = {"name": "Local WASM, WebGPU and Chromium / ubuntu-24.04",
                    "run_attempt": 1, "run_id": self.run_id, "head_sha": self.revision,
                    "status": "completed", "conclusion": "success"}
        earlier = {"total_count": 1, "jobs": [producer]}
        def query(path):
            if path == f"actions/runs/{self.run_id}/attempts/1/jobs?per_page=100":
                return copy.deepcopy(earlier)
            return self.query(path)
        result = prepare_ci(self.output, self.revision, self.artifact_id, self.run_id, self.attempt,
                            repo=self.repo, query=query, download=lambda _: self.wrapper)
        self.assertEqual(result["archive_sha256"], checksum(self.data))
        for bad in (None, {"total_count": 0, "jobs": []},
                    {"total_count": 2, "jobs": [producer, producer]},
                    {"total_count": 1, "jobs": [{**producer, "run_attempt": 2}]},
                    {"total_count": 1, "jobs": [{**producer, "head_sha": "e" * 40}]},
                    {"total_count": 1, "jobs": [{**producer, "run_id": 999}]},
                    {"total_count": 1, "jobs": [{**producer, "conclusion": "failure"}]}):
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "ARTIFACT_ATTEMPT"):
                check_ci_origin(self.artifact, self.run, self.jobs, self.revision,
                                self.run_id, self.attempt, origin_jobs=bad)
        self.artifact["name"] = f"platform-studio-{self.revision}-3"
        with self.assertRaisesRegex(ValueError, "ARTIFACT"):
            check_ci_origin(self.artifact, self.run, self.jobs, self.revision,
                            self.run_id, self.attempt, origin_jobs=earlier)

    def test_changed_archive_cannot_be_admitted_by_self_reported_hash_index(self):
        files = read_archive(self.data, ASSETS | {MANIFEST, INDEX})
        files["studio-app.mjs"] = b"substituted"
        manifest = json.loads(files[MANIFEST])
        manifest["assets"]["studio-app.mjs"] = checksum(files["studio-app.mjs"])
        files[MANIFEST] = json.dumps(manifest).encode()
        index = json.loads(files[INDEX])
        index["hashes"] = {n: checksum(b) for n, b in files.items() if n != INDEX}
        files[INDEX] = json.dumps(index).encode()
        forged = archive_bytes({ARCHIVE: archive_bytes(files)})
        with self.assertRaisesRegex(ValueError, "PROVIDER_DIGEST"):
            prepare_ci(self.output, self.revision, self.artifact_id, self.run_id, self.attempt,
                       repo=self.repo, query=self.query, download=lambda _: forged)
        self.assertFalse(self.output.exists())

    def test_stale_main_is_rejected_before_downloading_or_writing(self):
        downloaded = []
        def query(path):
            return {"commit": {"sha": "e" * 40}} if path == "branches/main" else self.query(path)
        with self.assertRaisesRegex(ValueError, "STALE_MAIN"):
            prepare_ci(self.output, self.revision, self.artifact_id, self.run_id, self.attempt,
                       repo=self.repo, query=query, download=lambda _: downloaded.append(True))
        self.assertEqual(downloaded, [])
        self.assertFalse(self.output.exists())

    def test_archive_rejects_traversal_extra_members_and_duplicate_names(self):
        for name in ("../private.bin", "/absolute", "extra.bin"):
            files = read_archive(self.data, ASSETS | {MANIFEST, INDEX})
            files[name] = b"synthetic"
            with self.subTest(name=name):
                with self.assertRaisesRegex(ValueError, "ARCHIVE_ALLOWLIST"):
                    unpack(archive_bytes(files), self.output, self.revision, repo=self.repo)
                self.assertFalse(self.output.exists())
        raw = io.BytesIO()
        with zipfile.ZipFile(raw, "w") as z:
            z.writestr(ARCHIVE, self.data)
            with self.assertWarns(UserWarning):
                z.writestr(ARCHIVE, self.data)
        with self.assertRaisesRegex(ValueError, "ARCHIVE_ALLOWLIST"):
            read_archive(raw.getvalue(), {ARCHIVE})

    def test_archive_rejects_symlink_and_oversized_declared_members(self):
        raw = io.BytesIO()
        with zipfile.ZipFile(raw, "w") as z:
            entry = zipfile.ZipInfo(ARCHIVE)
            entry.create_system = 3
            entry.external_attr = (stat.S_IFLNK | 0o777) << 16
            z.writestr(entry, "target")
        with self.assertRaisesRegex(ValueError, "ARCHIVE_TYPE"):
            read_archive(raw.getvalue(), {ARCHIVE})
        with self.assertRaisesRegex(ValueError, "ARCHIVE_SIZE"):
            read_archive(b"x" * (17 * 1024 * 1024), {ARCHIVE})

    def test_rejects_index_with_wrong_tree_or_missing_full_hashes(self):
        for change in ("tree", "no-hashes", "wrong-manifest-hash"):
            files = read_archive(self.data, ASSETS | {MANIFEST, INDEX})
            index = json.loads(files[INDEX])
            if change == "tree":
                index["platform"]["tree"] = "e" * 40
            elif change == "no-hashes":
                index["hashes"] = None
            else:
                index["hashes"][MANIFEST] = "e" * 64
            files[INDEX] = json.dumps(index).encode()
            with self.subTest(change=change):
                with self.assertRaisesRegex(ValueError, "SOURCE|INDEX|RELEASE_DIGEST"):
                    unpack(archive_bytes(files), self.output, self.revision, repo=self.repo)
                self.assertFalse(self.output.exists())

    def test_preview_package_cannot_be_promoted_to_release(self):
        preview = self.root / "preview"
        prepare_studio(self.bundle, preview, self.revision, repo=self.repo, preview_base=self.revision)
        file = self.root / "preview.zip"
        seal(preview, file, self.revision, repo=self.repo, preview_base=self.revision)
        with self.assertRaisesRegex(ValueError, "VERSION"):
            unpack(file.read_bytes(), self.output, self.revision, repo=self.repo)

    def test_signature_policy_is_enforced_and_signed_subject_must_match(self):
        bundle = self.root / BUNDLE
        bundle.write_text("{}")
        captured = []
        def verifier(args, **kwargs):
            captured.append(args)
            return subprocess.CompletedProcess(args, 0, json.dumps([
                {"verificationResult": {"statement": {"subject": [{"digest": {"sha256": checksum(self.data)}}]}}}
            ]).encode(), b"")
        verify_attestation(self.archive, bundle, self.revision, run=verifier)
        args = captured[0]
        for flag, expected in (("--repo", REPOSITORY), ("--signer-workflow", REPOSITORY + "/" + WORKFLOW),
                               ("--source-ref", "refs/heads/main"), ("--source-digest", self.revision),
                               ("--signer-digest", self.revision)):
            self.assertEqual(args[args.index(flag) + 1], expected)
        self.assertIn("--deny-self-hosted-runners", args)
        for code, output in ((1, b"signature rejected"), (0, b""), (0, b"[]"),
                             (0, b'[{"verificationResult":{"statement":{"subject":[]}}}]')):
            with self.subTest(code=code, output=output):
                with self.assertRaisesRegex(ValueError, "ATTESTATION"):
                    verify_attestation(self.archive, bundle, self.revision,
                                       run=lambda *a, **kw: subprocess.CompletedProcess(a, code, output, b""))

    def test_only_complete_stable_product_releases_are_previous_candidates(self):
        valid = {"tag_name": "studio-" + self.revision, "draft": False, "prerelease": False,
                 "assets": [{"name": ARCHIVE}, {"name": BUNDLE}]}
        query = lambda p: self.query("") if p == "" else valid
        self.assertEqual(previous(query), {"revision": self.revision})
        self.assertEqual(previous(lambda p: self.query("") if p == "" else None), {"revision": ""})
        for mutation in ({"draft": True}, {"prerelease": True}, {"assets": [{"name": ARCHIVE}]}):
            with self.subTest(mutation=mutation):
                with self.assertRaisesRegex(ValueError, "RELEASE"):
                    check_release({**valid, **mutation}, self.revision)

    def test_restore_checks_signature_before_any_output(self):
        release = {"tag_name": "studio-" + self.revision, "draft": False, "prerelease": False,
                   "assets": [{"name": ARCHIVE, "digest": "sha256:" + checksum(self.data)},
                              {"name": BUNDLE, "digest": "sha256:" + checksum(b"unsigned")}]}
        def query(p):
            if p == "":
                return self.query("")
            if p.startswith("git/ref"):
                return {"object": {"type": "commit", "sha": self.revision}}
            return release
        def fetch(tag, directory):
            (directory / ARCHIVE).write_bytes(self.data)
            (directory / BUNDLE).write_bytes(b"unsigned")
        with patch("scripts.studio_release.verify_attestation", side_effect=ValueError("E_STUDIO_RELEASE_ATTESTATION")):
            with self.assertRaisesRegex(ValueError, "ATTESTATION"):
                restore(self.revision, self.output, repo=self.repo, query=query, fetch=fetch)
        self.assertFalse(self.output.exists())

    def test_restore_preserves_bytes_and_rejects_changed_tag_or_provider_digest(self):
        release = {"tag_name": "studio-" + self.revision, "draft": False, "prerelease": False,
                   "assets": [{"name": ARCHIVE, "digest": "sha256:" + checksum(self.data)},
                              {"name": BUNDLE, "digest": "sha256:" + checksum(b"signature-fixture")}]}
        tag = {"object": {"type": "commit", "sha": self.revision}}
        downloads = []
        def query(p):
            return self.query("") if p == "" else tag if p.startswith("git/ref") else release
        def fetch(name, directory):
            downloads.append(name)
            (directory / ARCHIVE).write_bytes(self.data)
            (directory / BUNDLE).write_bytes(b"signature-fixture")
        with patch("scripts.studio_release.verify_attestation") as verifier:
            result = restore(self.revision, self.output, repo=self.repo, query=query, fetch=fetch)
            verifier.assert_called_once()
        self.assertEqual(result["hashes"], self.index["hashes"])
        self.assertEqual((self.output.parent / ARCHIVE).read_bytes(), self.data)
        for name in ASSETS | {MANIFEST}:
            self.assertEqual((self.output / name).read_bytes(), (self.site / name).read_bytes())
        bad_output = self.root / "rejected" / "site"
        tag["object"]["sha"] = "e" * 40
        with self.assertRaisesRegex(ValueError, "RELEASE_TAG"):
            restore(self.revision, bad_output, repo=self.repo, query=query, fetch=fetch)
        self.assertEqual(len(downloads), 1)
        tag["object"]["sha"] = self.revision
        release["assets"][0]["digest"] = "sha256:" + "e" * 64
        with patch("scripts.studio_release.verify_attestation") as verifier:
            with self.assertRaisesRegex(ValueError, "RELEASE_DIGEST"):
                restore(self.revision, bad_output, repo=self.repo, query=query, fetch=fetch)
            verifier.assert_not_called()
        self.assertFalse(bad_output.exists())

    def test_retain_cannot_promote_existing_release_with_retargeted_tag(self):
        bundle = self.root / BUNDLE
        bundle.write_text("signature-fixture")
        existing = {"id": 91, "tag_name": "studio-" + self.revision,
                    "draft": False, "prerelease": False, "target_commitish": "main"}
        def query(p):
            if p == "":
                return self.query("")
            if p.startswith("git/ref"):
                return {"object": {"type": "commit", "sha": "e" * 40}}
            if p == "releases?per_page=100":
                return [existing]
            if p == "releases/91":
                return existing
            self.fail("Unexpected API route " + p)
        with patch("scripts.studio_release.api", side_effect=query), \
                patch("scripts.studio_release.verify_attestation"), \
                patch("scripts.studio_release.gh") as command:
            with self.assertRaisesRegex(ValueError, "RELEASE_TAG"):
                retain(self.archive, bundle, self.revision, repo=self.repo)
            command.assert_not_called()

    @contextmanager
    def release_provider(self, *, draft=True, target=None, tag=None, existing=True, after_download=None,
                         new_draft_hidden_reads=0, created_target_override=None):
        """Модель GitHub: отсутствующий tag создаётся из Draft target при публикации."""
        bundle = self.root / BUNDLE
        bundle.write_bytes(b"signature-fixture")
        state = {"release": {"id": 91, "tag_name": "studio-" + self.revision,
                             "target_commitish": self.revision if target is None else target,
                             "draft": draft, "prerelease": False,
                             "assets": [] if draft else [{"name": ARCHIVE}, {"name": BUNDLE}]},
                 "tag": copy.deepcopy(tag), "existing": existing,
                 "created": False, "hidden_reads": new_draft_hidden_reads}
        calls = []
        def query(path):
            calls.append(("api", path))
            if path == "":
                return self.query("")
            if path == "releases?per_page=100":
                if state["created"] and state["hidden_reads"] > 0:
                    state["hidden_reads"] -= 1
                    return []  # GitHub REST has not yet exposed the successful new Draft.
                return [copy.deepcopy(state["release"])] if state["existing"] else []
            if path == "releases/tags/studio-" + self.revision:
                if state["release"]["draft"]:
                    raise ValueError("E_STUDIO_RELEASE_GITHUB_COMMAND")
                return copy.deepcopy(state["release"])
            if path == "releases/91":
                return copy.deepcopy(state["release"])
            if path == "git/ref/tags/studio-" + self.revision:
                return copy.deepcopy(state["tag"])
            self.fail("Unexpected API path: " + path)
        def command(*args, **kwargs):
            calls.append(("gh", *args))
            if args[:2] == ("release", "create"):
                state["existing"] = True
                state["created"] = True
                state["release"]["target_commitish"] = (created_target_override
                    if created_target_override is not None else args[args.index("--target") + 1])
            elif args[:2] == ("release", "upload"):
                state["release"]["assets"].append({"name": Path(args[3]).name})
            elif args[:2] == ("release", "download"):
                directory = Path(args[args.index("--dir") + 1])
                (directory / ARCHIVE).write_bytes(self.data)
                (directory / BUNDLE).write_bytes(bundle.read_bytes())
                if after_download:
                    after_download(state)
            elif args[:2] == ("release", "edit"):
                if state["tag"] is None:
                    state["tag"] = {"object": {"type": "commit", "sha": state["release"]["target_commitish"]}}
                state["release"]["draft"] = False
            else:
                self.fail("Unexpected release command: " + str(args))
        with patch("scripts.studio_release.api", side_effect=query), \
                patch("scripts.studio_release.gh", side_effect=command), \
                patch("scripts.studio_release.verify_attestation"):
            yield state, calls, bundle

    def test_retain_rejects_existing_draft_wrong_target_before_any_release_mutation(self):
        correct_tag = {"object": {"type": "commit", "sha": self.revision}}
        for target in ("e" * 40, "main", self.revision[:12], ""):
            for tag in (None, correct_tag):
                with self.subTest(target=target, tag=tag), self.release_provider(target=target, tag=tag) as (state, calls, bundle):
                    with self.assertRaises(ValueError):
                        retain(self.archive, bundle, self.revision, repo=self.repo)
                    self.assertEqual([c for c in calls if c[0] == "gh"], [])
                    self.assertTrue(state["release"]["draft"])

    def test_retain_rejects_wrong_existing_draft_tag_before_any_release_mutation(self):
        for tag in ({"object": {"type": "commit", "sha": "e" * 40}},
                    {"object": {"type": "tag", "sha": self.revision}}, {"object": {}}):
            with self.subTest(tag=tag), self.release_provider(tag=tag) as (state, calls, bundle):
                with self.assertRaisesRegex(ValueError, "RELEASE_TAG"):
                    retain(self.archive, bundle, self.revision, repo=self.repo)
                self.assertEqual([c for c in calls if c[0] == "gh"], [])
                self.assertTrue(state["release"]["draft"])

    def test_correct_existing_draft_checks_target_and_absent_or_present_tag_before_publish(self):
        correct_tag = {"object": {"type": "commit", "sha": self.revision}}
        for tag in (None, correct_tag):
            with self.subTest(tag=tag), self.release_provider(tag=tag) as (state, calls, bundle):
                result = retain(self.archive, bundle, self.revision, repo=self.repo)
                self.assertEqual(result["archive_sha256"], checksum(self.data))
                publish = next(i for i, c in enumerate(calls) if c[:3] == ("gh", "release", "edit"))
                self.assertEqual(calls[publish - 3:publish], [
                    ("api", "releases?per_page=100"),
                    ("api", "releases/91"),
                    ("api", "git/ref/tags/studio-" + self.revision)])
                self.assertFalse(any(c == ("api", "releases/tags/studio-" + self.revision)
                                     for c in calls))
                self.assertEqual(calls[-1], ("api", "git/ref/tags/studio-" + self.revision))
                self.assertFalse(state["release"]["draft"])

    def test_retain_rereads_target_and_tag_after_download_before_publishing(self):
        for changed in ("target", "tag"):
            def drift(state):
                if changed == "target":
                    state["release"]["target_commitish"] = "e" * 40
                else:
                    state["tag"] = {"object": {"type": "commit", "sha": "e" * 40}}
            with self.subTest(changed=changed), self.release_provider(after_download=drift) as (state, calls, bundle):
                with self.assertRaisesRegex(ValueError, "RELEASE_TARGET|RELEASE_TAG"):
                    retain(self.archive, bundle, self.revision, repo=self.repo)
                self.assertTrue(any(c[:3] == ("gh", "release", "download") for c in calls))
                self.assertFalse(any(c[:3] == ("gh", "release", "edit") for c in calls))
                self.assertTrue(state["release"]["draft"])

    def test_new_draft_uses_exact_target_and_rejects_conflicting_existing_tag(self):
        with self.release_provider(existing=False) as (state, calls, bundle):
            retain(self.archive, bundle, self.revision, repo=self.repo)
            create = next(c for c in calls if c[:3] == ("gh", "release", "create"))
            self.assertEqual(create[create.index("--target") + 1], self.revision)
            self.assertFalse(state["release"]["draft"])
        with self.release_provider(existing=False, tag={"object": {"type": "commit", "sha": "e" * 40}}) as (state, calls, bundle):
            with self.assertRaisesRegex(ValueError, "RELEASE_TAG"):
                retain(self.archive, bundle, self.revision, repo=self.repo)
            self.assertEqual([c for c in calls if c[0] == "gh"], [])

    def test_new_draft_delayed_rest_visibility_recovers_with_one_create(self):
        with self.release_provider(existing=False, new_draft_hidden_reads=3) as (state, calls, bundle):
            with patch("scripts.studio_release.time.sleep") as sleep:
                result = retain(self.archive, bundle, self.revision, repo=self.repo)
            self.assertEqual(result["archive_sha256"], checksum(self.data))
            self.assertEqual(sleep.call_count, 3)
            sleep.assert_any_call(2)
            self.assertEqual(len([c for c in calls if c[:3] == ("gh", "release", "create")]), 1)
            self.assertEqual(len([c for c in calls if c[:3] == ("gh", "release", "upload")]), 2)
            self.assertFalse(state["release"]["draft"])
            self.assertEqual(state["hidden_reads"], 0)

    def test_new_draft_permanent_rest_invisibility_fails_without_mutation(self):
        with self.release_provider(existing=False, new_draft_hidden_reads=20) as (state, calls, bundle):
            with patch("scripts.studio_release.time.sleep") as sleep:
                with self.assertRaisesRegex(ValueError, "RELEASE_CREATE"):
                    retain(self.archive, bundle, self.revision, repo=self.repo)
            self.assertEqual(sleep.call_count, 11)
            self.assertEqual(len([c for c in calls if c[:3] == ("gh", "release", "create")]), 1)
            self.assertFalse(any(c[:3] in (("gh", "release", "upload"), ("gh", "release", "edit"))
                                 for c in calls))
            self.assertTrue(state["release"]["draft"])

    def test_new_draft_wrong_target_rejects_immediately_without_retry(self):
        with self.release_provider(existing=False, created_target_override="e" * 40) as (state, calls, bundle):
            with patch("scripts.studio_release.time.sleep") as sleep:
                with self.assertRaisesRegex(ValueError, "RELEASE_TARGET"):
                    retain(self.archive, bundle, self.revision, repo=self.repo)
            sleep.assert_not_called()
            self.assertFalse(any(c[:3] in (("gh", "release", "upload"), ("gh", "release", "edit"))
                                 for c in calls))
            self.assertTrue(state["release"]["draft"])

    def test_published_release_is_revalidated_without_overwriting_assets(self):
        tag = {"object": {"type": "commit", "sha": self.revision}}
        with self.release_provider(draft=False, target="main", tag=tag) as (state, calls, bundle):
            retain(self.archive, bundle, self.revision, repo=self.repo)
            self.assertFalse(any(c[:3] == ("gh", "release", "upload") for c in calls))
            self.assertTrue(any(c[:3] == ("gh", "release", "edit") for c in calls))


    def test_real_draft_404_tag_lookup_does_not_block_id_based_retain(self):
        with self.release_provider() as (state, calls, bundle):
            result = retain(self.archive, bundle, self.revision, repo=self.repo)
            self.assertEqual(result["archive_sha256"], checksum(self.data))
            self.assertFalse(state["release"]["draft"])
            self.assertTrue(any(c == ("api", "releases/91") for c in calls))
            self.assertFalse(any(c == ("api", "releases/tags/studio-" + self.revision)
                                 for c in calls))
            self.assertEqual(len([c for c in calls if c[:3] == ("gh", "release", "upload")]), 2)

    def test_partial_draft_with_no_tag_resumes_without_create(self):
        with self.release_provider() as (state, calls, bundle):
            retain(self.archive, bundle, self.revision, repo=self.repo)
            self.assertFalse(any(c[:3] == ("gh", "release", "create") for c in calls))
            self.assertTrue(any(c[:3] == ("gh", "release", "edit") for c in calls))
            self.assertEqual({a["name"] for a in state["release"]["assets"]}, {ARCHIVE, BUNDLE})

    def test_release_snapshot_rejects_ambiguous_or_invalid_provider_draft(self):
        correct = {"id": 91, "tag_name": "studio-" + self.revision,
                   "draft": True, "prerelease": False, "target_commitish": self.revision}
        for listing in ([correct, correct], [{**correct, "id": 0}],
                        [{**correct, "id": "91"}], [correct] * 100):
            with self.subTest(listing=listing):
                with self.assertRaisesRegex(ValueError, "RELEASE_DUPLICATE|RELEASE_ID|RELEASE_LIST"):
                    release_snapshot(self.revision, lambda p: copy.deepcopy(listing))

    def test_release_snapshot_rejects_stale_provider_id_or_target(self):
        correct = {"id": 91, "tag_name": "studio-" + self.revision,
                   "draft": True, "prerelease": False, "target_commitish": self.revision}
        for changed in ({"id": 92}, {"tag_name": "studio-" + "e" * 40},
                        {"target_commitish": "e" * 40}, {"draft": False}):
            def query(path):
                if path == "releases?per_page=100":
                    return [copy.deepcopy(correct)]
                self.assertEqual(path, "releases/91")
                return {**correct, **changed}
            with self.subTest(changed=changed), self.assertRaisesRegex(ValueError, "RELEASE_ID|RELEASE_DRIFT"):
                release_snapshot(self.revision, query)

    def test_only_exact_studio_tag_404_is_optional_and_api_errors_fail_closed(self):
        path = "git/ref/tags/studio-" + self.revision
        def answer(error):
            return subprocess.CompletedProcess([], 1, b"", error)
        with patch("scripts.studio_release.subprocess.run", return_value=answer(b"gh: Not Found (HTTP 404)")):
            self.assertIsNone(api(path))
            self.assertIsNone(api("releases/latest"))
            for other in ("git/ref/tags/other", "git/ref/tags/studio-main", "releases/tags/studio-" + self.revision):
                with self.subTest(path=other), self.assertRaisesRegex(ValueError, "GITHUB_COMMAND"):
                    api(other)
        for error in (b"gh: Forbidden (HTTP 403)", b"gh: Failure (HTTP 500)", b"connection failed"):
            with self.subTest(error=error), patch("scripts.studio_release.subprocess.run", return_value=answer(error)):
                with self.assertRaisesRegex(ValueError, "GITHUB_COMMAND"):
                    api(path)
        with self.assertRaisesRegex(ValueError, "RELEASE_TAG"):
            check_tag(self.revision, lambda p: None)


class PagesVisibilityTests(unittest.TestCase):
    revision = "a" * 40
    run_id = 123
    artifact_id = 456
    attempt = 2

    def artifact(self, **changes):
        return {"id": self.artifact_id, "name": "github-pages-2", "expired": False,
                "size_in_bytes": 100, **changes}

    def provider(self, listings, *, drift=False):
        calls = []
        def query(path):
            calls.append(path)
            if path == "":
                return {"id": REPOSITORY_ID, "full_name": REPOSITORY}
            if path == "branches/main":
                return {"commit": {"sha": "b" * 40 if drift and calls.count(path) > 1 else self.revision}}
            if path == "actions/runs/123":
                return {"id": 123, "run_attempt": 2, "head_sha": self.revision,
                        "head_branch": "main", "path": WORKFLOW}
            if path == "actions/runs/123/artifacts?per_page=100":
                value = listings.pop(0) if len(listings) > 1 else listings[0]
                if isinstance(value, Exception):
                    raise value
                if isinstance(value, dict):
                    return copy.deepcopy(value)
                return {"total_count": len(value), "artifacts": copy.deepcopy(value)}
            self.fail(path)
        return query, calls

    def wait(self, query, delays, **kwargs):
        return wait_pages_artifact(self.artifact_id, self.run_id, self.attempt,
                                   self.revision, query=query, sleep=delays.append, **kwargs)

    def test_eventual_visibility_and_second_observation(self):
        a = self.artifact()
        query, calls = self.provider([[], [a], [], [a], [a]])
        delays = []
        self.assertEqual(self.wait(query, delays), {"artifact_id": 456, "name": "github-pages-2", "polls": 5})
        self.assertEqual(delays, [3] * 4)
        self.assertEqual(calls.count("branches/main"), 2)

    def test_fallback_is_distinct_and_exact(self):
        query, _ = self.provider([[self.artifact(id=111), self.artifact(name="github-pages-fallback-2")]])
        self.assertEqual(self.wait(query, [], fallback=True)["name"], "github-pages-fallback-2")

    def test_absence_has_bounded_timeout(self):
        query, _ = self.provider([[self.artifact(name="github-pages-1", id=111)]])
        delays = []
        with self.assertRaisesRegex(ValueError, "PAGES_NOT_VISIBLE"):
            self.wait(query, delays)
        self.assertEqual(delays, [3] * 19)

    def test_bad_identity_and_invalid_list_fail_immediately(self):
        a = self.artifact()
        for value in ([self.artifact(id=111)], [self.artifact(name="wrong")],
                      [a, a], [self.artifact(expired=True)], [self.artifact(size_in_bytes=0)],
                      {"total_count": 100, "artifacts": [a]}, {"total_count": "2", "artifacts": [a]},
                      ValueError("E_STUDIO_RELEASE_GITHUB_COMMAND")):
            query, _ = self.provider([value])
            delays = []
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "PAGES_|GITHUB_COMMAND"):
                self.wait(query, delays)
            self.assertEqual(delays, [])

    def test_incomplete_listing_resets_visibility_and_is_never_admitted(self):
        a = self.artifact()
        partial = {"total_count": 2, "artifacts": [a]}
        query, _ = self.provider([[a], partial, [a], [a]])
        delays = []
        self.assertEqual(self.wait(query, delays)["polls"], 4)
        self.assertEqual(delays, [3, 3, 3])
        query, _ = self.provider([partial])
        delays = []
        with self.assertRaisesRegex(ValueError, "PAGES_NOT_VISIBLE"):
            self.wait(query, delays)
        self.assertEqual(delays, [3] * 19)

    def test_stale_main_after_visibility_is_rejected(self):
        query, _ = self.provider([[self.artifact()]], drift=True)
        with self.assertRaisesRegex(ValueError, "STALE_MAIN"):
            self.wait(query, [])


if os.environ.get("STUDIO_REAL_GH_VERIFY") == "1":
    class RealVerifierTests(unittest.TestCase):
        def test_real_pinned_gh_rejects_unsigned_release(self):
            help_result = subprocess.run(["gh", "attestation", "verify", "--help"], capture_output=True, text=True)
            self.assertEqual(help_result.returncode, 0, help_result.stderr)
            self.assertIn("--source-digest", help_result.stdout)
            with tempfile.TemporaryDirectory() as directory:
                archive, bundle = Path(directory) / ARCHIVE, Path(directory) / BUNDLE
                archive.write_bytes(archive_bytes({"synthetic.txt": b"synthetic"}))
                bundle.write_text("{}")
                result = subprocess.run(["gh", "attestation", "verify", str(archive), "--bundle", str(bundle),
                                         "--repo", REPOSITORY, "--signer-workflow", REPOSITORY + "/" + WORKFLOW,
                                         "--source-ref", "refs/heads/main", "--source-digest", "e" * 40,
                                         "--deny-self-hosted-runners"], capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertRegex(result.stderr.lower(), "bundle|unmarshal|media.?type|parse|invalid json")
                print("REAL_GH_UNSIGNED_RELEASE_REJECTED")
