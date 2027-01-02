; Custom NSIS page for T13 storage locations.
;
; A "Data folder" page is shown after the install-directory page. The value is
; only written to location.json when it differs from the default
; (%APPDATA%\layout-app), so a normal install keeps a clean userData folder.
;
; Silent install (/D= must be the last argument):
;   Setup.exe /S /DATADIR=<data dir> /D=<install dir>
; Uninstall keeps data and location.json on purpose.
;
; User-facing strings use NSIS LangString with the numeric LCIDs of the two
; installer languages configured in electron-builder.yml (1033 = en-US,
; 1041 = ja-JP). NSIS picks the table matching the OS UI language and falls
; back to English; no language-selection dialog is shown.

!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "WordFunc.nsh"
!include "StrFunc.nsh"

; The uninstaller build includes this file too but only needs the installer
; macros. Keeping the variables out of that build avoids NSIS warning 6001
; ("variable not referenced"), which electron-builder treats as an error.
!ifndef BUILD_UNINSTALLER
${StrCase}

LangString DATADIR_PAGE_TITLE 1033 "Data folder"
LangString DATADIR_PAGE_TITLE 1041 "データフォルダ"
LangString DATADIR_PAGE_SUBTITLE 1033 "Choose where layouts, presets, themes and settings are stored."
LangString DATADIR_PAGE_SUBTITLE 1041 "レイアウト、プリセット、テーマ、設定の保存先を選択してください。"
LangString DATADIR_INTRO 1033 "Layouts, presets, themes, the keymap and settings are kept in this folder. The default is %APPDATA%\layout-app."
LangString DATADIR_INTRO 1041 "レイアウト、プリセット、テーマ、キーマップ、設定はこのフォルダに保存されます。既定は %APPDATA%\layout-app です。"
LangString DATADIR_BROWSE 1033 "Browse..."
LangString DATADIR_BROWSE 1041 "参照..."
LangString DATADIR_SELECT_FOLDER 1033 "Select data folder"
LangString DATADIR_SELECT_FOLDER 1041 "データフォルダを選択"
LangString DATADIR_FIELD_HINT 1033 "Data is saved in the folder above. It is kept when you uninstall the app."
LangString DATADIR_FIELD_HINT 1041 "データは上のフォルダに保存され、アンインストールしても残ります。"
LangString DATADIR_LATER 1033 "Customize individual folders later in Settings"
LangString DATADIR_LATER 1041 "個別のフォルダは後で設定画面から変更できます"
LangString DATADIR_RISK 1033 "Problem with the data location$\r$\n$\r$\nThe data folder overlaps the application folder, so an update or reinstall may delete your data. Other unexpected problems can also follow from where data is placed.$\r$\n$\r$\nKeep using this location? Choose No to pick a different folder (recommended)."
LangString DATADIR_RISK 1041 "データの保存先に問題があります$\r$\n$\r$\n保存先がアプリ本体のフォルダと重なっているため、アップデートや再インストールでデータが消える可能性があります。その他、保存先の配置によっては予期しない問題が起きる場合があります。$\r$\n$\r$\nこのまま使いますか?「いいえ」で別のフォルダを選べます（推奨）。"
LangString DATADIR_NO_SPACE 1033 "There is not enough free disk space to install layout-app in the chosen folder. Free up space or choose a different folder, then try again. Nothing has been written yet."
LangString DATADIR_NO_SPACE 1041 "選択したフォルダにインストールするための空き容量が不足しています。空きを増やすか別のフォルダを選んで、もう一度お試しください。まだ何も書き込んでいません。"

Var DataDir
Var DataDirDefault
Var DataDirField
Var DataDirBrowseButton
Var DataDirChanged
Var DataDirAck

!macro customInit
  StrCpy $DataDirDefault "$APPDATA\${APP_FILENAME}"
  StrCpy $DataDir "$DataDirDefault"
  StrCpy $DataDirChanged "0"
  StrCpy $DataDirAck "0"

  ${GetParameters} $R0
  ${GetOptions} $R0 "/DATADIR=" $R1
  ${IfNot} ${Errors}
    ${WordReplace} $R1 '"' "" "+" $R1
    ${If} $R1 != ""
      StrCpy $DataDir "$R1"
      StrCpy $DataDirChanged "1"
    ${EndIf}
  ${EndIf}

  ; Silent installs get no page to warn on: check free space before anything
  ; is written and stop with an error level instead of a partial install.
  ; A risky /DATADIR is left for the app's startup warning, which can offer
  ; the resolve/keep choice interactively.
  ${If} ${Silent}
    Call CheckInstallSpace
    ${If} $R9 == "0"
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
!macroend

; Sets $R9 to "1" when $DataDir overlaps $INSTDIR (inside, equal, or
; containing it), comparing case-insensitively with a separator boundary so
; "C:\app2" does not match "C:\app".
Function CheckDataDirRisk
  StrCpy $R9 "0"
  StrCpy $0 "$DataDir"
  StrCpy $1 "$INSTDIR"
  ; Strip one trailing separator (drive roots keep theirs and simply will
  ; not prefix-match a longer path without the boundary check below).
  StrLen $2 $0
  IntOp $2 $2 - 1
  StrCpy $3 $0 1 $2
  ${If} $3 == "\"
    StrCpy $0 $0 $2
  ${EndIf}
  StrLen $2 $1
  IntOp $2 $2 - 1
  StrCpy $3 $1 1 $2
  ${If} $3 == "\"
    StrCpy $1 $1 $2
  ${EndIf}
  ${StrCase} $0 $0 "L"
  ${StrCase} $1 $1 "L"
  ${If} $0 == $1
    StrCpy $R9 "1"
    Return
  ${EndIf}
  ; DataDir inside INSTDIR?
  StrLen $2 $1
  StrCpy $3 $0 $2
  ${If} $3 == $1
    StrCpy $4 $0 1 $2
    ${If} $4 == "\"
      StrCpy $R9 "1"
      Return
    ${EndIf}
  ${EndIf}
  ; INSTDIR inside DataDir?
  StrLen $2 $0
  StrCpy $3 $1 $2
  ${If} $3 == $0
    StrCpy $4 $1 1 $2
    ${If} $4 == "\"
      StrCpy $R9 "1"
    ${EndIf}
  ${EndIf}
FunctionEnd

; Sets $R9 to "1" when the install drive has room for the estimated size
; (ESTIMATED_SIZE is in KB, defined by electron-builder). Without the define
; the check passes: a missing estimate must not block installs.
Function CheckInstallSpace
  StrCpy $R9 "1"
  !ifdef ESTIMATED_SIZE
    ${DriveSpace} "$INSTDIR" "/D=F /S=K" $0
    ${If} $0 != ""
    ${AndIf} $0 < ${ESTIMATED_SIZE}
      StrCpy $R9 "0"
    ${EndIf}
  !endif
FunctionEnd

Function DataDirPageShow
  !insertmacro MUI_HEADER_TEXT "$(DATADIR_PAGE_TITLE)" "$(DATADIR_PAGE_SUBTITLE)"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 0 100% 24u "$(DATADIR_INTRO)"
  Pop $R0

  ${NSD_CreateText} 0 30u -84u 12u "$DataDir"
  Pop $DataDirField
  ${NSD_CreateBrowseButton} -80u 30u 80u 12u "$(DATADIR_BROWSE)"
  Pop $DataDirBrowseButton
  ; NSD_OnClick also receives the button's keyboard activation (Space/Enter
  ; when the button has focus), so the picker is not mouse-only.
  ${NSD_OnClick} $DataDirBrowseButton DataDirBrowseClick

  ${NSD_CreateLabel} 0 46u 100% 18u "$(DATADIR_FIELD_HINT)"
  Pop $R0

  ${NSD_CreateCheckbox} 0 68u 100% 12u "$(DATADIR_LATER)"
  Pop $R0
  ${NSD_Check} $R0

  nsDialogs::Show
FunctionEnd

Function DataDirBrowseClick
  ${NSD_GetText} $DataDirField $0
  nsDialogs::SelectFolderDialog "$(DATADIR_SELECT_FOLDER)" "$0"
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

  ; Free-space preflight before the install section writes anything.
  Call CheckInstallSpace
  ${If} $R9 == "0"
    MessageBox MB_OK|MB_ICONSTOP "$(DATADIR_NO_SPACE)"
    Abort
  ${EndIf}

  ; Warn (not refuse) when the data folder overlaps the application folder;
  ; keeping it records the acknowledgement in location.json.
  StrCpy $DataDirAck "0"
  Call CheckDataDirRisk
  ${If} $R9 == "1"
    MessageBox MB_YESNO|MB_ICONEXCLAMATION "$(DATADIR_RISK)" IDYES dataDirKeepRisk
    Abort
    dataDirKeepRisk:
    StrCpy $DataDirAck "1"
  ${EndIf}
FunctionEnd

!macro customPageAfterChangeDir
  Page custom DataDirPageShow DataDirPageLeave
!macroend

!macro customInstall
  ${If} $DataDirChanged == "1"
  ${OrIf} $DataDirAck == "1"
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
      ${If} $DataDirAck == "1"
        FileWriteUTF16LE $R3 '","riskAcknowledgedFor":["'
        FileWriteUTF16LE $R3 $R2
        FileWriteUTF16LE $R3 '"]}'
      ${Else}
        FileWriteUTF16LE $R3 '"}'
      ${EndIf}
      FileClose $R3
    locationWriteDone:
  ${EndIf}
!macroend

!endif

; Uninstaller strings/macros. The uninstaller build (BUILD_UNINSTALLER) is a
; separate compile; the installer build never references these.
!ifdef BUILD_UNINSTALLER

LangString UNINSTALL_CONFIRM 1033 "Uninstall layout-app?$\r$\n$\r$\nYour data folder (layouts, presets, themes, keymap, settings) and location.json are kept."
LangString UNINSTALL_CONFIRM 1041 "layout-app をアンインストールしますか?$\r$\n$\r$\nデータフォルダ (レイアウト、プリセット、テーマ、キーマップ、設定) と location.json は残ります。"

!macro customUnInit
  ; Silent uninstalls (CI and scripted upgrades) stay silent and unchanged.
  ${IfNot} ${Silent}
    MessageBox MB_YESNO|MB_ICONQUESTION "$(UNINSTALL_CONFIRM)" IDYES customUninstallConfirmOk
    Quit
    customUninstallConfirmOk:
  ${EndIf}
!macroend

!endif
