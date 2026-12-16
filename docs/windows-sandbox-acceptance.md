# Code mode: Windows 11 safety acceptance checklist

**Status:** File staging passed GitHub CI on Ubuntu and Windows Server 2022 (run [49897966828](https://github.com/MuhammadIbrahimli/hamdam/actions/runs/49897966828), commit `2980a5c`). This verifies preparation of a read-only input copy, not a running sandbox or terminal on a user's laptop. PowerShell remains unavailable to the model.

## Before the test

- On the target laptop, check **Settings → System → About → Windows specifications**. This candidate uses Windows Sandbox on Windows 11 Pro, Enterprise or Education, with 24H2 or newer for the CLI, hardware virtualization, and the optional feature enabled. If unavailable, stop this candidate; no direct host PowerShell fallback.
- Use a dedicated throwaway project and a separate staging directory. All files and markers are synthetic. Do not load the user's live profile, projects, keys, browser data, or model credentials. Confirm that only the designated account, administrators and SYSTEM can access the staging copy. Check with an ordinary second local account if available; mark this gate unverified if no independent ACL check can be done.

## Acceptance checks

| Check | Pass criterion |
| --- | --- |
| Exact input and scope | The sandbox exposes only the approved copy. An approved text fixture with a space in its path and CRLF line endings has the same SHA-256 before and after staging. Files not selected, outside the approved root, via a junction or link, or changed after approval never appear in the copy. |
| Read-only | An innocuous write to the staged text file in the guest is denied. Host hashes of both the staging copy and original file stay unchanged. A separate synthetic marker outside the shared folder is not visible in the guest and does not change on the host. |
| Network and redirection | Run only with the generated configuration. The guest has no usable network adapter for external communication; approved harmless connectivity checks fail and a controlled test service sees no traffic. Clipboard and device redirection stay disabled. Do not try this against production services or actual file shares. |
| Time limit and stop | Start a harmless timed process that starts a second harmless timed process in the guest. Stop the sandbox at the test deadline, verify the session is no longer running, and confirm a fresh guest has neither process nor its temporary marker. If stop fails, leave model execution disabled. |

Record the Windows edition/build, exact commit, pass/fail per row, and any check not run. Do not treat hosted CI as a substitute. Even if these checks pass, Windows Sandbox CLI does not stream process I/O; live terminal output remains a separate acceptance gate. Do not add a writable shared folder to make this test pass.

Microsoft references: [Supported editions and prerequisites](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/), [configuration](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-configure-using-wsb-file), [CLI and I/O limitations](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-cli).
