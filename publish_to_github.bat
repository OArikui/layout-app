@echo off
rem Creates the initial commit and publishes a PUBLIC GitHub repository with a description.
rem Usage: publish_to_github.bat [repo_name]     (default: layout-app)
rem Requires: git and GitHub CLI (gh), and "gh auth login" done once.
setlocal
set "NAME=%~1"
if "%NAME%"=="" set "NAME=layout-app"
set "DESC=Blender-style freely splittable layout desktop app with pluggable editor windows (Electron + TypeScript)"

where git >nul 2>&1
if errorlevel 1 goto :nogit
where gh >nul 2>&1
if errorlevel 1 goto :nogh
gh auth status >nul 2>&1
if errorlevel 1 goto :noauth

cd /d "%~dp0"
if exist ".git" goto :hasgit
git init -b main
if errorlevel 1 goto :fail
:hasgit
git add -A
if errorlevel 1 goto :fail
git commit -m "chore: initial commit (design docs, ADRs, v0.1.0 requirements, tasks, agent instructions, reference prototype)"
if errorlevel 1 goto :fail
gh repo create "%NAME%" --public --description "%DESC%" --source . --remote origin --push
if errorlevel 1 goto :fail
echo.
echo Done. Repository "%NAME%" was created and pushed.
pause
exit /b 0

:nogit
echo git not found. Install Git for Windows first.
pause
exit /b 1
:nogh
echo GitHub CLI (gh) not found. Install it from https://cli.github.com/ first.
pause
exit /b 1
:noauth
echo gh is not logged in. Run: gh auth login
pause
exit /b 1
:fail
echo.
echo FAILED. See messages above. (If the commit step failed: git config user.name / user.email)
pause
exit /b 1
