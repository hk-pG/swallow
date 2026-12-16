import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, lstatSync, mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sha256Pattern = /^[a-f0-9]{64}$/i;
const teamPattern = /^[A-Z0-9]{10}$/;

function runNative(command, args, extraEnv = {}, includeStderr = true) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", ...extraEnv },
    shell: false,
    timeout: 90_000,
    windowsHide: true,
  });
  if (result.status !== 0 || result.error) {
    throw new Error(
      !result.error
        ? `OS の検証ツールが失敗しました: ${basename(command)} による ${args[0]}`
        : `OS の検証ツールを実行できません: ${basename(command)}`,
    );
  }
  return includeStderr ? result.stdout + result.stderr : result.stdout;
}

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function verifyMacIdentity(path, teamId, isApp, run) {
  // Apple TN3127: use an Apple trust anchor and the Developer ID Application marker,
  // not merely the human-readable common name from the certificate.
  const requirement =
    "=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and " +
    'certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = "' +
    teamId +
    '"';
  run("/usr/bin/codesign", [
    "--verify",
    "--strict",
    ...(isApp ? ["--deep"] : []),
    "-R",
    requirement,
    path,
  ]);
  const info = run("/usr/bin/codesign", ["--display", "--verbose=4", path]);
  const lines = info.split(/\r?\n/);
  if (
    !lines.includes(`TeamIdentifier=${teamId}`) ||
    !lines.some((line) => line.startsWith("Authority=Developer ID Application: ")) ||
    (isApp && !lines.includes("Identifier=dev.swallow.app"))
  ) {
    throw new Error("Developer ID、Team ID または Swallow のアプリ識別子が一致しません");
  }
}

function verifyMac(file, teamId, run) {
  verifyMacIdentity(file, teamId, false, run);
  if (!run("/usr/sbin/spctl", ["--status"]).includes("assessments enabled")) {
    throw new Error("Gatekeeper が有効な macOS 環境で検証してください");
  }
  run("/usr/bin/xcrun", ["stapler", "validate", file]);
  run("/usr/sbin/spctl", [
    "--assess",
    "--type",
    "open",
    "--context",
    "context:primary-signature",
    file,
  ]);

  // Only mount a known, signature-verified installer, and never run the app.
  const mount = mkdtempSync(join(tmpdir(), "swallow-signature-"));
  let attached = false;
  try {
    run("/usr/bin/hdiutil", [
      "attach",
      "-readonly",
      "-nobrowse",
      "-noautoopen",
      "-mountpoint",
      mount,
      file,
    ]);
    attached = true;
    const app = join(mount, "Swallow.app");
    if (!lstatSync(app).isDirectory()) throw new Error("DMG 直下に Swallow.app がありません");
    verifyMacIdentity(app, teamId, true, run);
    run("/usr/sbin/spctl", ["--assess", "--type", "execute", app]);
  } finally {
    if (attached) run("/usr/bin/hdiutil", ["detach", mount]);
    rmdirSync(mount); // Never traverse the mounted disk for cleanup.
  }
}

const signatureQuery = [
  "$ErrorActionPreference = 'Stop'",
  // Do not let a PowerShell 7 caller's inherited module path select its assemblies.
  '$env:PSModulePath = "$PSHOME\\Modules"',
  'Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1"',
  "$sig = Get-AuthenticodeSignature -LiteralPath $env:SWALLOW_VERIFY_FILE",
  "$digest = $null",
  "if ($null -ne $sig.SignerCertificate) {",
  "  $hash = [System.Security.Cryptography.SHA256]::Create()",
  "  try { $digest = [BitConverter]::ToString($hash.ComputeHash($sig.SignerCertificate.RawData)).Replace('-', '') }",
  "  finally { $hash.Dispose() }",
  "}",
  "@{ status = [string]$sig.Status; type = [string]$sig.SignatureType; certificateSha256 = $digest;",
  "   timestamped = ($null -ne $sig.TimeStamperCertificate) } | ConvertTo-Json -Compress",
].join("\n");

function verifyWindows(file, expectedCert, run) {
  if (!process.env.SystemRoot) throw new Error("Windows システムディレクトリが見つかりません");
  const powershell = join(
    process.env.SystemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const data = JSON.parse(
    run(
      powershell,
      // Windows PowerShell expects UTF-16LE for a multi-line -EncodedCommand.
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(signatureQuery, "utf16le").toString("base64"),
      ],
      { SWALLOW_VERIFY_FILE: file },
      false,
    ),
  );
  if (
    data.status !== "Valid" ||
    data.type !== "Authenticode" ||
    data.timestamped !== true ||
    data.certificateSha256?.toLowerCase() !== expectedCert.toLowerCase()
  ) {
    throw new Error(
      "埋め込み Authenticode 署名、タイムスタンプ証明書、または発行元証明書が確認できません",
    );
  }
}

// The CLI validates one previously approved file; it has no signing or upload path.
export async function verifyArtifact(args, platform = process.platform, run = runNative) {
  const [target, path, expectedSha, signer] = args;
  if (args.length !== 4 || !path || !expectedSha || !sha256Pattern.test(expectedSha)) {
    throw new Error(
      "使い方: node scripts/release/verify-signature.mjs macos|windows ファイル SHA-256 発行元",
    );
  }
  const file = resolve(path);
  switch (target) {
    case "macos":
      if (
        platform !== "darwin" ||
        extname(file).toLowerCase() !== ".dmg" ||
        !signer ||
        !teamPattern.test(signer)
      ) {
        throw new Error("macOS 上で DMG と発行元の Team ID を指定してください");
      }
      break;
    case "windows":
      if (
        platform !== "win32" ||
        extname(file).toLowerCase() !== ".exe" ||
        !signer ||
        !sha256Pattern.test(signer)
      ) {
        throw new Error("Windows 上で EXE と発行元証明書の SHA-256 を指定してください");
      }
      break;
    default:
      throw new Error("対象は macos または windows です");
  }
  if (!lstatSync(file).isFile()) throw new Error("通常のファイルを指定してください");

  const digest = expectedSha.toLowerCase();
  if ((await sha256(file)) !== digest) throw new Error("承認済みファイルの SHA-256 と一致しません");
  if (target === "macos") verifyMac(file, signer, run);
  else verifyWindows(file, signer, run);
  if ((await sha256(file)) !== digest) throw new Error("検証中にファイルが変更されました");
  return {
    file: basename(file),
    sha256: digest,
    platform: target,
    signer,
    signatureVerified: true,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(JSON.stringify(await verifyArtifact(process.argv.slice(2))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
