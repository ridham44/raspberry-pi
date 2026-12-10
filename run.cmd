@echo off
rem Camera + AI stack:  run  |  run stop  |  run status
"%~dp0cabin\.venv\Scripts\python.exe" "%~dp0pcedge\run.py" %*
