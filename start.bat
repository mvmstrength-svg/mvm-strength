@echo off
title MVM Admission Enquiry & School Strength App
echo Starting MVM Admission Enquiry & School Strength Server...
start "" http://localhost:3480
node "%~dp0server.js"
pause
