; GrepLens installer hooks.
; Before files are copied (or removed), stop the GrepLens back end, so no file is locked ("Can't write ... ggml-*.dll").
; /T also ends the AI engine processes it started (they are tied to the back end). No PowerShell or script is used.

!macro GREPLENS_STOP_PROCESSES
  nsExec::Exec 'taskkill /F /T /IM greplens-backend.exe'
  Pop $0
  Sleep 1000
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro GREPLENS_STOP_PROCESSES
  ; the Diagnostics shortcut of versions before 0.2.0 ran a PowerShell script; GrepLens now collects diagnostics itself
  Delete "$SMPROGRAMS\GrepLens Diagnostics.lnk"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro GREPLENS_STOP_PROCESSES
  Delete "$SMPROGRAMS\GrepLens Diagnostics.lnk"
!macroend
