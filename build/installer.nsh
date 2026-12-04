; Custom NSIS page for T13 storage locations.
;
; A "Data folder" page is shown after the install-directory page. The value is
; only written to location.json when it differs from the default
; (%APPDATA%\layout-app), so a normal install keeps a clean userData folder.
;
; Silent install (/D= must be the last argument):
;   Setup.exe /S /DATADIR=<data dir> /D=<install dir>
; Uninstall keeps data and location.json on purpose.

!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "WordFunc.nsh"

; The uninstaller build includes this file too but only needs the installer
; macros. Keeping the variables out of that build avoids NSIS warning 6001
; ("variable not referenced"), which electron-builder treats as an error.
!ifndef BUILD_UNINSTALLER

Var DataDir
Var DataDirDefault
Var DataDirField
Var DataDirBrowseButton
Var DataDirChanged

!macro customInit
  StrCpy $DataDirDefault "$APPDATA\${APP_FILENAME}"
  StrCpy $DataDir "$DataDirDefault"
  StrCpy $DataDirChanged "0"

  ${GetParameters} $R0
  ${GetOptions} $R0 "/DATADIR=" $R1
  ${IfNot} ${Errors}
    ${WordReplace} $R1 '"' "" "+" $R1
    ${If} $R1 != ""
      StrCpy $DataDir "$R1"
      StrCpy $DataDirChanged "1"
    ${EndIf}
  ${EndIf}
!macroend

Function DataDirPageShow
  !insertmacro MUI_HEADER_TEXT "Data folder" "Choose where layouts, presets, themes and settings are stored."
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 0 100% 24u "Layouts, presets, themes, the keymap and settings are kept in this folder. The default is %APPDATA%\layout-app."
  Pop $1

  ${NSD_CreateText} 0 30u -84u 12u "$DataDir"
  Pop $DataDirField
  ${NSD_CreateBrowseButton} -80u 30u 80u 12u "Browse..."
  Pop $DataDirBrowseButton
  ${NSD_OnClick} $DataDirBrowseButton DataDirBrowseClick

  ${NSD_CreateCheckbox} 0 50u 100% 12u "Customize individual folders later in Settings"
  Pop $2
  ${NSD_Check} $2

  nsDialogs::Show
FunctionEnd

Function DataDirBrowseClick
  ${NSD_GetText} $DataDirField $0
  nsDialogs::SelectFolderDialog "Select data folder" "$0"
  Pop $1
  ${If} $1 != error
    ${NSD_SetText} $DataDirField "$1"
  ${EndIf}
FunctionEnd

Function DataDirPageLeave
  ${NSD_GetText} $DataDirField $0
  ${If} $0 == ""
    StrCpy $0 "$DataDirDefault"
  ${EndIf}
  ${WordReplace} $0 '"' "" "+" $0
  StrCpy $DataDir "$0"
  ${If} $DataDir == $DataDirDefault
    StrCpy $DataDirChanged "0"
  ${Else}
    StrCpy $DataDirChanged "1"
  ${EndIf}
FunctionEnd

!macro customPageAfterChangeDir
  Page custom DataDirPageShow DataDirPageLeave
!macroend

!macro customInstall
  ${If} $DataDirChanged == "1"
    CreateDirectory "$DataDir"
    CreateDirectory "$APPDATA\${APP_FILENAME}"
    ; JSON accepts forward slashes; this avoids escaping every backslash.
    ${WordReplace} $DataDir "\" "/" "+" $R2
    FileOpen $R3 "$APPDATA\${APP_FILENAME}\location.json" w
    IfErrors locationWriteDone
      ; UTF-16LE with a BOM keeps non-ASCII folder names intact; the app detects it.
      FileWriteByte $R3 255
      FileWriteByte $R3 254
      FileWriteUTF16LE $R3 '{"version":1,"base":"'
      FileWriteUTF16LE $R3 $R2
      FileWriteUTF16LE $R3 '"}'
      FileClose $R3
    locationWriteDone:
  ${EndIf}
!macroend

!endif
