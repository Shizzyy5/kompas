; Компас — установщик для Windows 10/11 x64. Собирается exe/installer/make.sh (makensis в Docker).
Unicode true
ManifestDPIAware true
!include MUI2.nsh
!include x64.nsh
!include LogicLib.nsh

!ifndef VERSION
  !define VERSION "1.0.0"
!endif
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Kompas"

Name "Компас"
Caption "Компас — установка"
OutFile "/out/Kompas-Setup.exe"
InstallDir "$PROGRAMFILES64\Kompas"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
BrandingText "Компас ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1049 "ProductName" "Компас"
VIAddVersionKey /LANG=1049 "FileDescription" "Компас — установка"
VIAddVersionKey /LANG=1049 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1049 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1049 "LegalCopyright" "Компас"

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Установка «Компаса»"
!define MUI_WELCOMEPAGE_TEXT "«Компас» — программа для интерактивных панелей школы: расписание, звонки, учителя, карта с маршрутами, объявления, столовая, справка о школе.$\r$\n$\r$\nЭтот компьютер станет сервером: программа будет работать в фоне и запускаться сама при включении. Панели школы подключаются к нему по сети.$\r$\n$\r$\nНажмите «Далее»."
!define MUI_FINISHPAGE_TITLE "«Компас» установлен"
!define MUI_FINISHPAGE_TEXT "На рабочем столе появились ярлыки:$\r$\n  • «Компас — админка» — здесь школа всё заполняет;$\r$\n  • «Компас — панель» — экран панели во весь экран (выйти: кнопка «×» в углу или Alt+F4).$\r$\n$\r$\nЛогин и пароль администратора — в окне, которое показалось перед этой страницей."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Открыть админку"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenAdmin
!define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\Инструкция.txt"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Показать инструкцию"
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Russian"

!define PS 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File'

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Нужна 64-битная Windows 10 или 11."
    Abort
  ${EndIf}
  SetRegView 64
FunctionEnd

Function OpenAdmin
  ; Через проводник — чтобы Edge открылся от обычного пользователя, а не от администратора.
  Exec '"$WINDIR\explorer.exe" "$SMPROGRAMS\Компас\Компас — админка.lnk"'
FunctionEnd

Function ShowPassword
  ; Сервер при первом запуске пишет логин и пароль в admin-password.txt (папка доступна только администраторам).
  StrCpy $3 "$APPDATA\Kompas\data\admin-password.txt"
  ${If} ${FileExists} $3
    ; Файл в UTF-8; NSIS читает текст в кодировке ANSI, поэтому сам пароль (латиница и цифры) достаём через PowerShell.
    nsExec::ExecToStack `powershell.exe -NoProfile -NonInteractive -Command "((Get-Content -Encoding UTF8 '$3')[1] -split ': ',2)[1].Trim()"`
    Pop $0
    Pop $1
    MessageBox MB_ICONINFORMATION "Вход в админку (ярлык «Компас — админка»):$\r$\n$\r$\n    Логин:   admin$\r$\n    Пароль:  $1$\r$\nБольшие и маленькие буквы различаются. Запишите пароль, после первого входа смените его: «Настройки» → «Сменить пароль».$\r$\n$\r$\nПароль также сохранён в файле (открывается только от администратора):$\r$\n$3"
  ${Else}
    MessageBox MB_ICONINFORMATION "Данные школы сохранились с прошлой установки — вход в админку с прежним логином и паролем."
  ${EndIf}
FunctionEnd

Section "Компас"
  SetShellVarContext all
  SetOutPath $INSTDIR
  ; Обновление: остановить работающий сервер, чтобы заменить файлы.
  ${If} ${FileExists} "$INSTDIR\tools\service.ps1"
    DetailPrint "Остановка прежней версии…"
    nsExec::ExecToLog '${PS} "$INSTDIR\tools\service.ps1" -Action stop -Dir "$INSTDIR"'
    Pop $0
  ${EndIf}
  RMDir /r "$INSTDIR\public"
  File /r "/stage/*"
  WriteUninstaller "$INSTDIR\Удалить Компас.exe"

  DetailPrint "Запуск сервера…"
  nsExec::ExecToLog '${PS} "$INSTDIR\tools\service.ps1" -Action install -Dir "$INSTDIR"'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_ICONEXCLAMATION "Сервер не запустился (код $0). Перезагрузите компьютер — он запустится сам. Если не помогло, пришлите разработчику снимок этого окна."
  ${EndIf}

  CreateDirectory "$SMPROGRAMS\Компас"
  CreateShortcut "$SMPROGRAMS\Компас\Компас — админка.lnk" "$INSTDIR\Kompas.exe" "--open admin" "$INSTDIR\Kompas.exe" 0 SW_SHOWNORMAL "" "Админка: расписание, учителя, карта, объявления, о школе"
  CreateShortcut "$SMPROGRAMS\Компас\Компас — панель.lnk" "$INSTDIR\Kompas.exe" "--open panel" "$INSTDIR\Kompas.exe" 0 SW_SHOWNORMAL "" "Экран панели во весь экран (выйти: «×» в углу или Alt+F4)"
  CreateShortcut "$SMPROGRAMS\Компас\Инструкция.lnk" "$INSTDIR\Инструкция.txt"
  CreateShortcut "$SMPROGRAMS\Компас\Удалить Компас.lnk" "$INSTDIR\Удалить Компас.exe"
  CreateShortcut "$DESKTOP\Компас — админка.lnk" "$INSTDIR\Kompas.exe" "--open admin" "$INSTDIR\Kompas.exe" 0 SW_SHOWNORMAL "" "Админка «Компаса»"
  CreateShortcut "$DESKTOP\Компас — панель.lnk" "$INSTDIR\Kompas.exe" "--open panel" "$INSTDIR\Kompas.exe" 0 SW_SHOWNORMAL "" "Экран панели во весь экран"

  WriteRegStr HKLM "${UNKEY}" "DisplayName" "Компас"
  WriteRegStr HKLM "${UNKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNKEY}" "Publisher" "Компас"
  WriteRegStr HKLM "${UNKEY}" "DisplayIcon" "$INSTDIR\Kompas.exe"
  WriteRegStr HKLM "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNKEY}" "UninstallString" '"$INSTDIR\Удалить Компас.exe"'
  WriteRegDWORD HKLM "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNKEY}" "NoRepair" 1
  WriteRegDWORD HKLM "${UNKEY}" "EstimatedSize" 100000

  Call ShowPassword
SectionEnd

Section "Uninstall"
  SetShellVarContext all
  SetRegView 64
  nsExec::ExecToLog '${PS} "$INSTDIR\tools\service.ps1" -Action uninstall -Dir "$INSTDIR"'
  Pop $0
  Delete "$DESKTOP\Компас — админка.lnk"
  Delete "$DESKTOP\Компас — панель.lnk"
  RMDir /r "$SMPROGRAMS\Компас"
  ; Только своё содержимое — папку установки могли выбрать любую.
  RMDir /r "$INSTDIR\public"
  RMDir /r "$INSTDIR\kiosk"
  RMDir /r "$INSTDIR\tools"
  Delete "$INSTDIR\Kompas.exe"
  Delete "$INSTDIR\kompas.json"
  Delete "$INSTDIR\Инструкция.txt"
  Delete "$INSTDIR\Удалить Компас.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKLM "${UNKEY}"
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Удалить и данные школы (учителя, расписание, карта, объявления, пароли)?$\r$\n$\r$\nЕсли нажать «Нет», они сохранятся в $APPDATA\Kompas и подхватятся при новой установке." IDNO keep
    RMDir /r "$APPDATA\Kompas"
  keep:
SectionEnd
