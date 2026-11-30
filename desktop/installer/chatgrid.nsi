Unicode true
SetCompressor /SOLID lzma
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ChatGrid"
Name "ChatGrid"
OutFile "..\dist\ChatGrid-${VERSION}-windows-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\ChatGrid"
RequestExecutionLevel user
ShowInstDetails show
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var UpdateInstall

Function .onInit
  ${GetParameters} $0
  ${GetOptions} $0 "/UPDATEPID=" $1
  ${If} ${Errors}
    ${GetOptions} $0 "/UPDATESTART=" $2
    ${If} ${Errors}
      ClearErrors
      Return
    ${EndIf}
    Goto invalid
  ${EndIf}
  ${GetOptions} $0 "/UPDATESTART=" $2
  IntFmt $3 "%u" $1
  System::Int64Op $2 + 0
  Pop $4
  StrCpy $5 $2 1
  ${If} $1 != $3
  ${OrIf} $1 == 0
  ${OrIf} $2 != $4
  ${OrIf} $2 == 0
  ${OrIf} $5 == "-"
    Goto invalid
  ${EndIf}

  ; The app can exit before setup starts. A creation timestamp distinguishes
  ; the original process from a reused PID, and the open handle survives exit.
  System::Call 'kernel32::OpenProcess(i 0x00101000, i 0, i r1) p .r3 ?e'
  Pop $4
  ${If} $3 == 0
    ${If} $4 != 87 ; ERROR_INVALID_PARAMETER (the process is gone)
      Goto wait_failed
    ${EndIf}
  ${Else}
    System::Call 'kernel32::GetProcessTimes(p r3, *l .r4, *l, *l, *l) i .r5'
    ${If} $5 == 0
      System::Call 'kernel32::CloseHandle(p r3)'
      Goto wait_failed
    ${EndIf}
    StrCpy $5 0
    ${If} $4 == $2
      System::Call 'kernel32::WaitForSingleObject(p r3, i 30000) i .r5'
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r3)'
    ${If} $5 != 0 ; WAIT_OBJECT_0
      Goto wait_failed
    ${EndIf}
  ${EndIf}

  ReadRegStr $0 HKCU "${UNINSTALL_KEY}" "InstallLocation"
  ${If} $0 != ""
    StrCpy $INSTDIR $0
  ${EndIf}
  ClearErrors
  StrCpy $UpdateInstall 1
  SetSilent silent
  Return

invalid:
  MessageBox MB_OK|MB_ICONSTOP "ChatGrid could not start the update because the app supplied invalid setup information. You can run setup again."
  Abort
wait_failed:
  MessageBox MB_OK|MB_ICONSTOP "ChatGrid could not confirm that the app closed. Close ChatGrid and run the installer again."
  Abort
FunctionEnd

Function .onInstSuccess
  ${If} $UpdateInstall == 1
    ClearErrors
    Exec '"$INSTDIR\chatgrid.exe"'
    ${If} ${Errors}
      MessageBox MB_OK|MB_ICONEXCLAMATION "ChatGrid was updated. Open it from the Start menu to continue."
    ${EndIf}
  ${EndIf}
FunctionEnd

Section "ChatGrid"
  SetOutPath "$INSTDIR"
  File "..\dist\payload\*.*"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$SMPROGRAMS\ChatGrid.lnk" "$INSTDIR\chatgrid.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "ChatGrid"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\ChatGrid.lnk"
  !include "..\dist\uninstall-files.nsh"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
SectionEnd
