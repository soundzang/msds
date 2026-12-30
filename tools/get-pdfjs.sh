#!/bin/sh
# PDF 글자 읽기용 pdf.js 를 이 앱 안에 내려받아 둡니다. (한 번만 하면 되고, 인터넷이 막힌 학교망에서도 쓸 수 있게 됩니다)
# 사용법: 앱 폴더에서  sh tools/get-pdfjs.sh
set -e
V=4.10.38
B=https://cdn.jsdelivr.net/npm/pdfjs-dist@$V/build
cd "$(dirname "$0")/.."
mkdir -p vendor/pdfjs
curl -fL "$B/pdf.min.mjs" -o vendor/pdfjs/pdf.min.mjs
curl -fL "$B/pdf.worker.min.mjs" -o vendor/pdfjs/pdf.worker.min.mjs
echo "완료: vendor/pdfjs/ 에 2개 파일을 저장했습니다. (pdf.js $V)"
