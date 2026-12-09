# Deploys the cloud bot (spec v6-deploy D3-D6, D12). Yarin runs it; Claude never deploys.
# Settings: .env.deploy next to the repo root (git-ignored; template scripts/deploy.env.example). Secrets stay in Secret Manager.
# Usage: scripts/deploy.ps1 [-Step all|queue|service|url|scheduler|webhook|voyage-key]
#   voyage-key: copies VOYAGE_API_KEY from the repo's .env into Secret Manager (spec v10 E1); run once, before service.
param([ValidateSet("all", "queue", "service", "url", "scheduler", "webhook", "voyage-key")][string]$Step = "all")
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent

$cfgFile = Join-Path $root ".env.deploy"
if (-not (Test-Path $cfgFile)) { throw "Missing $cfgFile (copy scripts/deploy.env.example and fill it in)." }
$cfg = @{}
foreach ($line in Get-Content $cfgFile) {
  if ($line -match '^\s*([A-Z_]+)\s*=\s*(.*)$') { $cfg[$Matches[1]] = $Matches[2].Trim() }
}
function Need($name) { if (-not $cfg[$name]) { throw "$name is empty in .env.deploy" }; return $cfg[$name] }

$project = Need "GCP_PROJECT"
$region = Need "REGION"
$service = "expense-agent"
$queue = Need "TASKS_QUEUE"
$runAccount = Need "RUN_SERVICE_ACCOUNT"
$invoker = Need "TASKS_INVOKER"
$job = "expense-remind"
# Project for this run only; the PC's gcloud default stays on whatever the other bots use.
$prevProject = $env:CLOUDSDK_CORE_PROJECT
$env:CLOUDSDK_CORE_PROJECT = $project
try {

# gcloud is a native command: $ErrorActionPreference does not stop on its failures, so each required call is checked.
function Assert-Ok($what) { if ($LASTEXITCODE -ne 0) { throw "gcloud failed: $what (exit $LASTEXITCODE); nothing after this step ran." } }
function Get-ServiceUrl {
  $u = gcloud run services describe $service --region $region --format "value(status.url)"
  Assert-Ok "read the service URL"
  if (-not $u) { throw "Service $service has no URL yet; run the service step first." }
  return "$u".Trim()
}

if ($Step -in "all", "queue") {
  Write-Host "== queue ${queue}: one task at a time, no automatic re-runs (a re-run repeats a whole month)"
  $exists = gcloud tasks queues describe $queue --location $region --format "value(name)" 2>$null
  $verb = if ($exists) { "update" } else { "create" }
  gcloud tasks queues $verb $queue --location $region --max-concurrent-dispatches 1 --max-attempts 1
  Assert-Ok "$verb the queue"
}

if ($Step -eq "voyage-key") {
  Write-Host "== secret voyage-key from VOYAGE_API_KEY in .env (the value is never printed)"
  $line = Get-Content (Join-Path $root ".env") | Where-Object { $_ -match '^\s*VOYAGE_API_KEY\s*=' } | Select-Object -First 1
  $key = if ($line) { ($line -split '=', 2)[1].Trim().Trim('"') } else { "" }
  if (-not $key) { throw "VOYAGE_API_KEY is empty in .env" }
  $tmp = Join-Path ([IO.Path]::GetTempPath()) "expense-agent-voyage.txt"
  [IO.File]::WriteAllText($tmp, $key, [Text.UTF8Encoding]::new($false))
  try {
    gcloud secrets describe voyage-key 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { gcloud secrets versions add voyage-key --data-file $tmp | Out-Null }
    else { gcloud secrets create voyage-key --replication-policy automatic --data-file $tmp | Out-Null }
    Assert-Ok "store voyage-key"
  } finally { Remove-Item $tmp -ErrorAction SilentlyContinue }
  gcloud secrets add-iam-policy-binding voyage-key --member "serviceAccount:$runAccount" --role roles/secretmanager.secretAccessor | Out-Null
  Assert-Ok "let the service read voyage-key"
}

if ($Step -in "all", "service") {
  Write-Host "== service ${service}: build from the Dockerfile, max 1 instance, 15 min requests"
  # A redeploy keeps the real URL; only the first deploy waits for the url step.
  $known = gcloud run services describe $service --region $region --format "value(status.url)" 2>$null
  $serviceUrl = if ($known) { "$known".Trim() } else { "pending" }
  $vars = [ordered]@{
    TELEGRAM_ALLOWED_USERS = Need 'TELEGRAM_ALLOWED_USERS'
    GCP_PROJECT = $project; GCS_BUCKET = Need 'GCS_BUCKET'; TASKS_LOCATION = $region; TASKS_QUEUE = $queue
    TASKS_INVOKER = $invoker; GRAPH_CLIENT_ID = Need 'GRAPH_CLIENT_ID'; GRAPH_REFRESH_SECRET = Need 'GRAPH_REFRESH_SECRET'
    WORKBOOK = Need 'WORKBOOK'; BOOKS = Need 'BOOKS'; DATABASE_URL = Need 'DATABASE_URL'
    BUDGET_SOFT_USD = Need 'BUDGET_SOFT_USD'; BUDGET_HARD_USD = Need 'BUDGET_HARD_USD'; TRACE_SINK = "stdout"
    SERVICE_URL = $serviceUrl
  }
  # A YAML file (each value a JSON string) survives any character in a value: '@' in emails, ';' and Hebrew in BOOKS.
  $envFile = Join-Path ([IO.Path]::GetTempPath()) "expense-agent-env.yaml"
  $yaml = ($vars.GetEnumerator() | ForEach-Object { "$($_.Key): $(ConvertTo-Json ([string]$_.Value) -Compress)" }) -join "`n"
  [IO.File]::WriteAllText($envFile, $yaml, [Text.UTF8Encoding]::new($false))
  $secrets = @(
    "ANTHROPIC_API_KEY=anthropic-key:latest", "GEMINI_API_KEY=gemini-key:latest", "TELEGRAM_BOT_TOKEN=telegram-bot:latest",
    "TELEGRAM_WEBHOOK_SECRET=telegram-webhook:latest", "DATABASE_AUTH_TOKEN=turso-db:latest"
  )
  # Merchant vectors are optional (spec v10): the key goes in only once the voyage-key step stored it.
  gcloud secrets describe voyage-key 2>$null | Out-Null
  if ($LASTEXITCODE -eq 0) { $secrets += "VOYAGE_API_KEY=voyage-key:latest" } else { Write-Host "   no voyage-key secret: merchant vectors stay off" }
  $secrets = $secrets -join ","
  gcloud run deploy $service --source $root --region $region --service-account $runAccount `
    --min-instances 0 --max-instances 1 --memory (Need "RUN_MEMORY") --timeout 15m --allow-unauthenticated `
    --env-vars-file $envFile --set-secrets $secrets
  # Remove-Item is a cmdlet, so $LASTEXITCODE still holds gcloud's exit code for Assert-Ok.
  Remove-Item $envFile -ErrorAction SilentlyContinue
  Assert-Ok "build and deploy the service"
}

if ($Step -eq "url" -or ($Step -in "all", "service" -and $serviceUrl -eq "pending")) {
  $url = Get-ServiceUrl
  Write-Host "== SERVICE_URL = $url (also the audience of every task token)"
  gcloud run services update $service --region $region --update-env-vars "SERVICE_URL=$url" | Out-Null
  Assert-Ok "set SERVICE_URL"
}

if ($Step -in "all", "scheduler") {
  $url = Get-ServiceUrl
  Write-Host "== scheduler ${job}: the reminder on the 1st, 09:00 Israel time"
  $exists = gcloud scheduler jobs describe $job --location $region --format "value(name)" 2>$null
  $verb = if ($exists) { "update" } else { "create" }
  gcloud scheduler jobs $verb http $job --location $region --schedule "0 9 1 * *" --time-zone "Asia/Jerusalem" `
    --uri "$url/tasks/remind" --http-method POST --oidc-service-account-email $invoker --oidc-token-audience $url
  Assert-Ok "$verb the scheduler job"
}

if ($Step -in "all", "webhook") {
  $url = Get-ServiceUrl
  Write-Host "== Telegram webhook -> $url/telegram (the PC bot refuses to start while this is set)"
  $bot = gcloud secrets versions access latest --secret telegram-bot
  Assert-Ok "read the telegram-bot secret"
  $hook = gcloud secrets versions access latest --secret telegram-webhook
  Assert-Ok "read the telegram-webhook secret"
  $body = @{ url = "$url/telegram"; secret_token = $hook; allowed_updates = @("message", "callback_query"); drop_pending_updates = $false } | ConvertTo-Json
  $r = Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$bot/setWebhook" -ContentType "application/json" -Body $body
  if (-not $r.ok) { throw "Telegram refused the webhook: $($r.description)" }
  Write-Host "   Telegram says: ok=$($r.ok) $($r.description)"
}
} finally { $env:CLOUDSDK_CORE_PROJECT = $prevProject }
