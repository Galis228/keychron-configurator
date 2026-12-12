; Перед установкой и удалением принудительно закрываем запущенную программу,
; чтобы установщик не останавливался с ошибкой «Неможливо закрити».
!macro customCheckAppRunning
  nsExec::Exec 'taskkill /F /T /IM "${APP_EXECUTABLE_FILENAME}"'
  Pop $0
  Sleep 1000
!macroend
