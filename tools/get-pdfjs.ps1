# PDF 글자 읽기용 pdf.js 를 이 앱 안에 내려받아 둡니다. (윈도우 PowerShell)
# 사용법: 앱 폴더에서  powershell -ExecutionPolicy Bypass -File tools\get-pdfjs.ps1
$ErrorActionPreference = 'Stop'
$V = '4.10.38'
$B = "https://cdn.jsdelivr.net/npm/pdfjs-dist@$V/build"
$root = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $root 'vendor\pdfjs'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Invoke-WebRequest "$B/pdf.min.mjs" -OutFile (Join-Path $dir 'pdf.min.mjs')
Invoke-WebRequest "$B/pdf.worker.min.mjs" -OutFile (Join-Path $dir 'pdf.worker.min.mjs')
Write-Host "완료: vendor\pdfjs 에 2개 파일을 저장했습니다. (pdf.js $V)"
