# Switching a shop PC from the DEV connector to the prod connector

This PC already runs the old **DEV** connector. We **stop DEV for good** and run only the
**prod** connector. Nothing is deleted: DEV is only stopped and disabled.

Details for each step are in [RADIOSOFT-CUSTOMER-ONBOARDING.md](RADIOSOFT-CUSTOMER-ONBOARDING.md)
(the section names like **D4** or **E2** below point there).

| | DEV (old, will be stopped) | PROD (new) |
| --- | --- | --- |
| Windows service | `HishobRadioSoftDev` | `HishobRadioSoft` |
| Program folder | `C:\Program Files\HishobConnectorDev` | `C:\Program Files\HishobConnector` |
| Data folder | `C:\ProgramData\HishobConnectorDev` | `C:\ProgramData\HishobConnector` |
| Server | `hishob-dev.onrender.com` | `hishob-anuj.onrender.com` (built in, can't be changed) |

The two never share files, so installing prod can't damage DEV.

## Rules for this visit

- **Never** delete either `C:\ProgramData\Hishob…` folder.
- **Never** run `sc.exe delete` or uninstall anything.
- Do the work outside busy billing hours.
- If any step fails, stop and ask. Don't try to "fix" it by reinstalling.

---

## Before you go to the PC (on the Mac)

1. **Package ready:** `HishobConnector-0.3.0-real-prod-windows-x64.zip` and
   `SHA256SUMS.txt`, downloaded from GitHub Actions (onboarding **B4**).
2. **Shop approved in prod:** the scope was created with the `radiosoft_real_scope`
   command and `show` prints `"revoked": false` (onboarding **B3** and **C1**).
3. **Owner login:** you can sign in to the **prod** Hishob app as the shop owner.

---

## Step 1: check the PC (changes nothing)

Open **PowerShell as Administrator** (Start → type *PowerShell* → right-click → *Run as
administrator*). Paste each block and note the answers.

```powershell
# 1. Windows, 64-bit, PC name, admin, script policy
(Get-CimInstance Win32_OperatingSystem).Caption
[Environment]::Is64BitOperatingSystem
$env:COMPUTERNAME
([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Get-ExecutionPolicy -List
```
Expect: 64-bit `True`, admin `True`.

```powershell
# 2. Hishob and SQL Server services
Get-CimInstance Win32_Service | Where-Object { $_.Name -like 'Hishob*' -or $_.Name -like 'MSSQL*' } |
    Select-Object Name, State, StartMode, StartName, PathName | Format-List
```
Expect `HishobRadioSoftDev` and `MSSQL$SQLEXPRESS`. There must be **no** `HishobRadioSoft`
yet. Note the DEV service's `StartName`, for example `SHOP-PC\HishobDevReader`: that is
the **reader account** used in Step 4.

```powershell
# 3. Existing Hishob folders
Get-ChildItem $env:ProgramFiles, $env:ProgramData -Filter 'Hishob*' -Directory | Select-Object FullName
```
Expect only the `…Dev` folders. No `HishobConnector` folder without "Dev" yet.

```powershell
# 4. DEV connector status
$dev = (Get-ChildItem "$env:ProgramFiles\HishobConnectorDev" -Recurse -Filter 'HishobConnectorDev.exe' | Select-Object -First 1).FullName
& $dev status
```
Note `pending_observations` and `source_error`. `source_error: null` means the reader
account can read RadioSoft, so it can be reused for prod.

```powershell
# 5. Reader account is not an administrator
Get-LocalUser | Where-Object Name -like 'Hishob*' | Select-Object Name, Enabled, PasswordExpires
Get-LocalGroupMember -SID 'S-1-5-32-544' | Select-Object Name
```
The reader account must **not** be in the second list.

```powershell
# 6. Driver, internet to prod, clock
Get-OdbcDriver -Platform 64-bit | Select-Object Name
Invoke-RestMethod https://hishob-anuj.onrender.com/health
Get-Date
```
Expect `SQL Server Native Client 10.0`, `status: ok` (it can take up to a minute while the
server wakes up), and the correct date and time.

**Continue only if everything matches.** You also need the reader account's **password**.
If nobody knows it, see "If the reader password is lost" at the end.

---

## Step 2: stop DEV for good (nothing deleted)

```powershell
Stop-Service HishobRadioSoftDev
Set-Service HishobRadioSoftDev -StartupType Disabled
Get-Service HishobRadioSoftDev
```
Expect `Stopped`. If you can still sign in to the **DEV** app, also tap
**Stop and revoke DEV connector** there.

## Step 3: copy and check the package

Follow onboarding **D1**: copy both files to `C:\HishobSetup\`, compare the hash, unblock
and unzip, and `cd` into the unzipped folder.

## Step 4: install the prod service

Reuse the existing reader account from Step 1, which already has read access to RadioSoft.
Skip onboarding D2 and D3.

```powershell
Set-ExecutionPolicy -Scope Process Bypass    # this window only
$reader = Get-Credential "$env:COMPUTERNAME\HishobDevReader"   # use the exact name from Step 1
.\Install-Service-Prod.ps1 -ServiceCredential $reader
sc.exe config HishobRadioSoft start= delayed-auto
$exe = "$env:ProgramFiles\HishobConnector\0.3.0\HishobConnector\HishobConnector.exe"
```
Expect `Installed stopped. …`. Windows Home only: also do onboarding **D4.5**.

## Step 5: connect it to the shop (owner app and PC)

1. In the **prod** app as the owner: **Dashboard → Live RadioSoft bills & collections →
   Connection settings**. Check the details, tick the box, tap **Confirm setup** (onboarding **E1**).
2. Tap **Show nonsecret PC binding**, copy it to the PC and save it as
   `C:\HishobSetup\binding.json` (onboarding **E2**). Then:
   ```powershell
   & $exe configure --binding C:\HishobSetup\binding.json
   ```
   No output means it worked. Don't add `--origin`.
3. Pair (onboarding **E3**):
   ```powershell
   & $exe pair
   ```
   In the app tap **Create five-minute pairing code**, type the 8 digits into the PC window,
   click **Pair / Retry** and wait for **Connected**.
4. Start it (onboarding **E4**):
   ```powershell
   Start-Service HishobRadioSoft
   & $exe status
   ```
   Within a minute: `mode: RUNNING`, `worker_alive: true`, `source_error: null`.

## Step 6: final checks

- [ ] `Get-Service Hishob*` shows `HishobRadioSoft` **Running** and `HishobRadioSoftDev` **Stopped**.
- [ ] Make 2 or 3 bills in RadioSoft and print them. Printing is no slower, and the bills appear in the app with the same amounts.
- [ ] Restart the PC, wait 3 minutes without signing in, then sign in and check `& $exe status`: still running. DEV is still stopped.
- [ ] Delete `C:\HishobSetup\binding.json`. Keep everything else.

## If the reader password is lost

Because DEV is stopped for good, you can set a new password on the same account. Its read
access to RadioSoft stays as it is. Do this **after Step 2**:

```powershell
$pw = Read-Host "New password for the reader account" -AsSecureString
Set-LocalUser -Name HishobDevReader -Password $pw    # use the exact name from Step 1
```
Save the new password in your password manager, then continue with Step 3.
