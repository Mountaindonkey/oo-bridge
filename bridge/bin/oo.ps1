#!/usr/bin/env pwsh
$basedir = Split-Path $MyInvocation.MyCommand.Definition -Parent
$entry = Join-Path $basedir "oo.js"
if ($MyInvocation.ExpectingInput) {
  $input | & node $entry $args
} else {
  & node $entry $args
}
exit $LASTEXITCODE
