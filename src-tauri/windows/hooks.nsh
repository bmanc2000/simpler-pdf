; Tauri NSIS installer hooks (bundle.windows.nsis.installerHooks in tauri.conf.json).
;
; Tauri's own file association writes the SimplerPDF.Document ProgId and .pdf -> ProgId.
; Windows only lists an app under Settings > Default apps (and lets the user pick it
; there) when it is a "registered application" with Capabilities, so add those too.
; Capabilities live under the app's own key (${MANUPRODUCTKEY}).
; The names must match src-tauri/src/default_app.rs (PROG_ID, REGISTERED_NAME).

!define SPDF_PROGID "SimplerPDF.Document"
!define SPDF_REGNAME "Simpler PDF"

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "${MANUPRODUCTKEY}\Capabilities" "ApplicationName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${MANUPRODUCTKEY}\Capabilities" "ApplicationDescription" "A small, fast PDF reader"
  WriteRegStr SHCTX "${MANUPRODUCTKEY}\Capabilities" "ApplicationIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "${MANUPRODUCTKEY}\Capabilities\FileAssociations" ".pdf" "${SPDF_PROGID}"
  WriteRegStr SHCTX "Software\RegisteredApplications" "${SPDF_REGNAME}" "${MANUPRODUCTKEY}\Capabilities"

  ; "Open with" lists, and a friendly name for the ProgId's verb.
  WriteRegStr SHCTX "Software\Classes\.pdf\OpenWithProgids" "${SPDF_PROGID}" ""
  WriteRegStr SHCTX "Software\Classes\${SPDF_PROGID}" "FriendlyTypeName" "PDF Document"
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe" "FriendlyAppName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".pdf" ""
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""

  ; SHCNE_ASSOCCHANGED: let Explorer pick up the new association without a sign-out.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; An update runs the old uninstaller first; keep the registration then.
  ${If} $UpdateMode <> 1
    DeleteRegValue SHCTX "Software\RegisteredApplications" "${SPDF_REGNAME}"
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}\Capabilities"
    ; Tauri keeps the install folder here for a reinstall; a full uninstall needn't.
    DeleteRegValue SHCTX "${MANUPRODUCTKEY}" ""
    DeleteRegKey /ifempty SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"
    DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids" "${SPDF_PROGID}"
    DeleteRegKey /ifempty SHCTX "Software\Classes\.pdf\OpenWithProgids"
    ; Tauri's unassociate restores the previous .pdf class but leaves its backup value,
    ; and an empty default when there was none.
    DeleteRegValue SHCTX "Software\Classes\.pdf" "${SPDF_PROGID}_backup"
    ReadRegStr $R0 SHCTX "Software\Classes\.pdf" ""
    ${If} $R0 == ""
      DeleteRegValue SHCTX "Software\Classes\.pdf" ""
    ${EndIf}
    DeleteRegKey /ifempty SHCTX "Software\Classes\.pdf"
    DeleteRegKey SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${EndIf}
!macroend
