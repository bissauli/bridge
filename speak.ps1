param(
    [Parameter(Mandatory = $true)]
    [string]$TextFile,
    [string]$Voice = "auto",
    [int]$Rate = 0,
    [int]$Volume = 100
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $TextFile)) { exit 0 }
$text = Get-Content -Path $TextFile -Raw -Encoding UTF8
if ([string]::IsNullOrWhiteSpace($text)) { exit 0 }

# Clean up markdown/symbols and emoji surrogate pairs that sound awkward in TTS
$clean = $text -replace '\*+', '' -replace '_+', ' ' -replace '~+', '' -replace '`+', ''
$clean = [regex]::Replace($clean, '[\uD800-\uDBFF][\uDC00-\uDFFF]|[\u2300-\u23FF\u2600-\u27BF\uFE0F]', ' ')
$clean = $clean -replace '\s+', ' '
$clean = $clean.Trim()
if (-not $clean) { exit 0 }

Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.Rate = [Math]::Max(-10, [Math]::Min(10, $Rate))
$synth.Volume = [Math]::Max(0, [Math]::Min(100, $Volume))

$installed = @($synth.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name })

if ($Voice -and $Voice -ne "auto" -and ($installed -contains $Voice)) {
    $synth.SelectVoice($Voice)
} else {
    $isSpanish = ($clean -match '[áéíóúñÁÉÍÓÚÑ¿¡]') -or ($clean -match '\b(hola|que|qué|como|cómo|estás|estas|gracias|bueno|bien|quiero|puedo|pantalla|porque|también|pero|para|con|todo|nada|sí|muy)\b')
    if ($isSpanish -and ($installed -contains "Microsoft Sabina Desktop")) {
        $synth.SelectVoice("Microsoft Sabina Desktop")
    } elseif ($installed -contains "Microsoft Zira Desktop") {
        $synth.SelectVoice("Microsoft Zira Desktop")
    }
}

$synth.Speak($clean)
$synth.Dispose()
