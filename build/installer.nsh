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

; The uninstaller build includes this file too but only needs the installer
; macros. Keeping the variables out of that build avoids NSIS warning 6001
; ("variable not referenced"), which electron-builder treats as an error.
!ifndef BUILD_UNINSTALLER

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
