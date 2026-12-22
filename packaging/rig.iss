; Rig's Windows installer (Inno Setup 6). Built by scripts/installer.ts, which passes AppVersion,
; NumericVersion, Arch, RigExe, LicenseDir, NpmLicenses and, with signing set up, Signed and the
; rigsign tool.
; Installs for the current user, without admin rights. The user's ~/.rig is never touched.

[Setup]
; Never change AppId: it is how an update finds the installed copy.
AppId={{7C0B6E0B-5C0E-4E0A-9B43-3D1F6A52C8E4}
AppName=Rig
AppVersion={#AppVersion}
AppVerName=Rig {#AppVersion}
AppPublisher=Voidforge Limited
VersionInfoVersion={#NumericVersion}
DefaultDirName={autopf}\Rig
PrivilegesRequired=lowest
ArchitecturesAllowed={#Arch}
ArchitecturesInstallIn64BitMode={#Arch}
MinVersion=10.0.17763
DisableProgramGroupPage=yes
DisableReadyPage=yes
ChangesEnvironment=yes
; A running Rig is asked about in PrepareToInstall: closing it would drop the user's sessions.
CloseApplications=no
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=Rig
UninstallDisplayIcon={app}\rig.exe
#ifdef Signed
SignTool=rigsign
SignedUninstaller=yes
#endif

[Files]
Source: "{#RigExe}"; DestDir: "{app}"; DestName: "rig.exe"; Flags: ignoreversion
Source: "{#LicenseDir}\LICENSE*"; DestDir: "{app}\licenses\opentui"; Flags: ignoreversion
Source: "{#LicenseDir}\PATENTS*"; DestDir: "{app}\licenses\opentui"; Flags: ignoreversion
Source: "{#LicenseDir}\AUTHORS*"; DestDir: "{app}\licenses\opentui"; Flags: ignoreversion
Source: "{#LicenseDir}\FFMPEG-SOURCE.md"; DestDir: "{app}\licenses\opentui"; Flags: ignoreversion
Source: "{#NpmLicenses}"; DestDir: "{app}\licenses"; Flags: ignoreversion
Source: "licenses\bun-*.md"; DestDir: "{app}\licenses"; Flags: ignoreversion

[Messages]
FinishedLabelNoIcons=Rig is installed. Open a new terminal, go to a project folder and run: rig%n%nRig needs Claude Code, installed and signed in.
FinishedLabel=Rig is installed. Open a new terminal, go to a project folder and run: rig%n%nRig needs Claude Code, installed and signed in.

[Code]
const
  EnvKey = 'Environment';
  RunningText = 'Rig is running. Quit it in every terminal, then try again.';

{ Windows does not let a running program's file be opened for writing. }
function RigIsRunning(): Boolean;
var
  Exe: String;
  Stream: TFileStream;
begin
  Result := False;
  Exe := ExpandConstant('{app}\rig.exe');
  if not FileExists(Exe) then Exit;
  try
    Stream := TFileStream.Create(Exe, fmOpenReadWrite or fmShareDenyNone);
    Stream.Free;
  except
    Result := True;
  end;
end;

{ The user's Path without Dir, every other entry as it was. }
function PathWithout(Path, Dir: String): String;
var
  Entry: String;
  P: Integer;
  First, Trailing: Boolean;
begin
  Result := '';
  Trailing := (Path <> '') and (Path[Length(Path)] = ';');
  First := True;
  while Path <> '' do
  begin
    P := Pos(';', Path);
    if P = 0 then P := Length(Path) + 1;
    Entry := Copy(Path, 1, P - 1);
    Delete(Path, 1, P);
    if CompareText(RemoveBackslashUnlessRoot(Entry), Dir) <> 0 then
    begin
      if not First then Result := Result + ';';
      Result := Result + Entry;
      First := False;
    end;
  end;
  if Trailing and (Result <> '') then Result := Result + ';';
end;

function HasEntry(Path, Dir: String): Boolean;
begin
  Path := ';' + Lowercase(Path) + ';';
  Dir := ';' + Lowercase(Dir);
  Result := (Pos(Dir + ';', Path) > 0) or (Pos(Dir + '\;', Path) > 0);
end;

{ Adds or removes the app folder. A Path that exists but cannot be read is left alone. }
procedure UpdatePath(Add: Boolean);
var
  Path, Updated, Dir: String;
begin
  Dir := ExpandConstant('{app}');
  Path := '';
  if RegValueExists(HKEY_CURRENT_USER, EnvKey, 'Path') and
     not RegQueryStringValue(HKEY_CURRENT_USER, EnvKey, 'Path', Path) then
  begin
    Log('The user Path could not be read; not changed.');
    Exit;
  end;
  Updated := Path;
  if not HasEntry(Path, Dir) then
  begin
    if not Add then Exit;
    if (Path <> '') and (Path[Length(Path)] <> ';') then Updated := Path + ';' + Dir
    else if Path <> '' then Updated := Path + Dir + ';' { keeps the final ; for the uninstall }
    else Updated := Dir;
  end
  else if not Add then Updated := PathWithout(Path, Dir);
  if Updated <> Path then
    RegWriteExpandStringValue(HKEY_CURRENT_USER, EnvKey, 'Path', Updated);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if RigIsRunning() then Result := RunningText;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then UpdatePath(True);
end;

function InitializeUninstall(): Boolean;
begin
  Result := not RigIsRunning();
  if not Result then SuppressibleMsgBox(RunningText, mbError, MB_OK, IDOK);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then UpdatePath(False);
end;
