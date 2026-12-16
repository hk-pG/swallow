import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { verifyArtifact } from "./verify-signature.mjs";

const bytes = "synthetic input, not an installer\n";
const checksum = createHash("sha256").update(bytes).digest("hex");
const team = "DEMO123456";
const signer = "c".repeat(64);

function artifact(t, name) {
  const temp = mkdtempSync(join(tmpdir(), "swallow-verification-test-"));
  t.after(() => rmSync(temp, { force: true, recursive: true }));
  const file = join(temp, name);
  writeFileSync(file, bytes);
  return file;
}

test("wrong host or checksum stops before any OS verification tool", async (t) => {
  const file = artifact(t, "Swallow.dmg");
  const never = () => assert.fail("should not call OS tooling");
  await assert.rejects(verifyArtifact(["macos", file, checksum, team], "linux", never), /macOS 上/);
  await assert.rejects(
    verifyArtifact(["macos", file, "a".repeat(64), team], "darwin", never),
    /SHA-256/,
  );
});

function fakeMac(options = {}) {
  const calls = [];
  const run = (command, args) => {
    const key = `${command.slice(command.lastIndexOf("/") + 1)}:${args[0]}`;
    calls.push(key);
    if (key === options.fail) throw new Error("synthetic native rejection");
    if (key === "spctl:--status")
      return options.gatekeeperDisabled ? "assessments disabled" : "assessments enabled";
    if (key === "codesign:--display") {
      return (
        "Authority=Developer ID Application: Fixture\nTeamIdentifier=" +
        team +
        "\nIdentifier=" +
        (options.badId ? "org.example.other" : "dev.swallow.app") +
        "\n"
      );
    }
    if (key === "hdiutil:attach") {
      assert.ok(args.includes("-readonly"));
      assert.ok(args.includes("-noautoopen"));
      mkdirSync(join(args[args.indexOf("-mountpoint") + 1], "Swallow.app"));
    }
    if (key === "hdiutil:detach") rmSync(join(args[1], "Swallow.app"), { recursive: true });
    return "";
  };
  return { calls, run };
}

test("macOS policy expects notarized DMG and verifies the mounted app separately", async (t) => {
  const file = artifact(t, "Swallow.dmg");
  const { calls, run } = fakeMac();
  const result = await verifyArtifact(["macos", file, checksum, team], "darwin", run);
  assert.equal(result.sha256, checksum);
  assert.deepEqual(calls, [
    "codesign:--verify",
    "codesign:--display",
    "spctl:--status",
    "xcrun:stapler",
    "spctl:--assess",
    "hdiutil:attach",
    "codesign:--verify",
    "codesign:--display",
    "spctl:--assess",
    "hdiutil:detach",
  ]);
});

test("macOS missing notarization or disabled Gatekeeper stops before mount", async (t) => {
  const file = artifact(t, "Swallow.dmg");
  for (const options of [{ fail: "xcrun:stapler" }, { gatekeeperDisabled: true }]) {
    const { calls, run } = fakeMac(options);
    await assert.rejects(verifyArtifact(["macos", file, checksum, team], "darwin", run));
    assert.ok(!calls.includes("hdiutil:attach"));
  }
});

test("macOS wrong app identifier fails and still unmounts", async (t) => {
  const file = artifact(t, "Swallow.dmg");
  const { calls, run } = fakeMac({ badId: true });
  await assert.rejects(verifyArtifact(["macos", file, checksum, team], "darwin", run), /識別子/);
  assert.equal(calls.at(-1), "hdiutil:detach");
});

test("Windows requires an embedded valid timestamped signature with the pinned certificate", async (t) => {
  if (!process.env.SystemRoot) {
    process.env.SystemRoot = "C:\\Windows";
    t.after(() => delete process.env.SystemRoot);
  }
  const file = artifact(t, "Swallow [candidate].exe");
  const evidence = {
    status: "Valid",
    type: "Authenticode",
    timestamped: true,
    certificateSha256: signer.toUpperCase(),
  };
  const run = (patch) => (_command, args, options) => {
    assert.equal(options.SWALLOW_VERIFY_FILE, file);
    assert.ok(args.includes("-NoProfile"));
    const code = Buffer.from(args[args.indexOf("-EncodedCommand") + 1], "base64").toString(
      "utf16le",
    );
    assert.match(code, /Get-AuthenticodeSignature -LiteralPath \$env:SWALLOW_VERIFY_FILE/);
    assert.ok(!code.includes(file), "user path is never part of PowerShell source");
    return JSON.stringify({ ...evidence, ...patch });
  };
  const args = ["windows", file, checksum, signer];
  assert.equal((await verifyArtifact(args, "win32", run({}))).sha256, checksum);
  for (const patch of [
    { status: "NotSigned" },
    { type: "Catalog" },
    { timestamped: false },
    { certificateSha256: "b".repeat(64) },
  ]) {
    await assert.rejects(verifyArtifact(args, "win32", run(patch)), /署名/);
  }
  await assert.rejects(
    verifyArtifact(args, "win32", (...params) => {
      writeFileSync(file, "tampered bytes");
      return run({})(...params);
    }),
    /変更/,
  );
});

test("automatic tag releases remain clearly marked preview drafts", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );
  assert.match(
    workflow,
    /gh release create[^\n]+[\s\S]+--draft --title "[^"]+preview: signature unverified\)"/,
  );
  assert.match(workflow, /--notes "[^"]+Keep this draft unpublished/);
  assert.doesNotMatch(workflow, /gh release edit|--draft=false/);
});

test("CLI rejects a native unsigned fixture, or rejects an unsupported host", (t) => {
  const windows = process.platform === "win32";
  const mac = process.platform === "darwin";
  const file = artifact(t, windows ? "Swallow [unsigned].exe" : "Swallow [unsigned].dmg");
  let digest = checksum;
  if (mac || windows) {
    // These shape-valid test artifacts are unsigned and are never executed.
    rmSync(file);
    const source = `${file}-source`;
    const powershell = join(
      process.env.SystemRoot ?? "",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    if (mac) {
      mkdirSync(source);
      writeFileSync(join(source, "README.txt"), bytes);
    }
    // Add-Type treats the output path as a wildcard; only the verifier uses a literal path.
    const compiled = join(dirname(file), "unsigned-fixture.exe");
    const fixture = windows
      ? spawnSync(
          powershell,
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$ErrorActionPreference = 'Stop'; Add-Type -TypeDefinition 'public class Fixture { public static void Main() {} }' -OutputType ConsoleApplication -OutputAssembly $env:SWALLOW_VERIFY_FIXTURE",
          ],
          {
            encoding: "utf8",
            env: { ...process.env, SWALLOW_VERIFY_FIXTURE: compiled },
            timeout: 30_000,
          },
        )
      : spawnSync("/usr/bin/hdiutil", ["create", "-srcfolder", source, "-format", "UDZO", file], {
          encoding: "utf8",
          timeout: 30_000,
        });
    assert.equal(fixture.status, 0, fixture.stderr);
    if (windows) {
      renameSync(compiled, file);
      const probe = spawnSync(
        powershell,
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          [
            "$ErrorActionPreference = 'Stop'",
            '$env:PSModulePath = "$PSHOME\\Modules"',
            'Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1"',
            "(Get-AuthenticodeSignature -LiteralPath $env:SWALLOW_VERIFY_FIXTURE).Status.ToString()",
          ].join("; "),
        ],
        {
          encoding: "utf8",
          env: { ...process.env, SWALLOW_VERIFY_FIXTURE: file },
          timeout: 30_000,
        },
      );
      assert.equal(probe.status, 0, probe.stderr);
      assert.equal(probe.stdout.trim(), "NotSigned");
    }
    digest = createHash("sha256").update(readFileSync(file)).digest("hex");
  }
  const script = fileURLToPath(new URL("./verify-signature.mjs", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [script, windows ? "windows" : "macos", file, digest, windows ? signer : team],
    {
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, "");
  assert.match(
    result.stderr,
    windows ? /Authenticode/ : mac ? /codesign による --verify/ : /macOS 上/,
  );
});
