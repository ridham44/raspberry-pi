@echo off
rem Camera + AI stack (Node edge app):  run  |  run stop  |  run status      (in PowerShell: .\run)
if not exist "%~dp0edge\dist\cli\cli.js" (
  echo First run: building the edge app...
  pushd "%~dp0edge" && call npm install && call npm run build & popd
)
node "%~dp0edge\dist\cli\cli.js" %*
