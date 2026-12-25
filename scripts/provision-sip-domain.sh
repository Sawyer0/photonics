#!/usr/bin/env bash
# Provision a Twilio SIP Domain for the dispatcher softphone (hackathon shape).
# Idempotent: reuses the domain and credential list if they already exist.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

if [ ! -f .env ]; then
  echo "Missing .env in $REPO_ROOT" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
source .env
set +a

: "${TWILIO_ACCOUNT_SID:?TWILIO_ACCOUNT_SID is required}"
: "${TWILIO_AUTH_TOKEN:?TWILIO_AUTH_TOKEN is required}"
: "${PUBLIC_BASE_URL:?PUBLIC_BASE_URL is required}"

ROOT="https://api.twilio.com/2010-04-01/Accounts/$TWILIO_ACCOUNT_SID"
AUTH="$TWILIO_ACCOUNT_SID:$TWILIO_AUTH_TOKEN"
USER_NAME="dispatcher"
LIST_NAME="photonics-softphone"

json_field() {
  local field="$1"
  python3 -c 'import json,sys; d=json.load(sys.stdin); v=d.get(sys.argv[1],""); print(v if isinstance(v,str) else "")' "$field"
}

find_sid_by_friendly_name() {
  local key="$1"
  local name="$2"
  python3 -c 'import json,sys
key,name=sys.argv[1],sys.argv[2]
d=json.load(sys.stdin)
items=d.get(key,[]) or []
print(next((x.get("sid","") for x in items if x.get("friendly_name")==name), ""))' "$key" "$name"
}

find_cred_sid_by_username() {
  local username="$1"
  python3 -c 'import json,sys
username=sys.argv[1]
d=json.load(sys.stdin)
items=d.get("credentials",[]) or []
print(next((x.get("sid","") for x in items if x.get("username")==username), ""))' "$username"
}

require_sid() {
  local label="$1"
  local resp="$2"
  local sid
  sid="$(printf '%s' "$resp" | json_field sid)"
  if [ -z "$sid" ]; then
    echo "Twilio API error while ${label}: $(printf '%s' "$resp" | json_field message)" >&2
    echo "$resp" >&2
    exit 1
  fi
  printf '%s' "$sid"
}

# --- softphone password: generate once, store in .env, never print -----------
if ! grep -q '^SIP_SOFTPHONE_PASSWORD=' .env; then
  # Twilio requires >=12 chars with upper, lower and a digit (error 21240).
  PW="Aa1$(openssl rand -hex 12)"
  printf '\nSIP_SOFTPHONE_PASSWORD=%s\n' "$PW" >> .env
  echo "generated SIP_SOFTPHONE_PASSWORD and appended it to .env"
else
  PW="$(grep '^SIP_SOFTPHONE_PASSWORD=' .env | cut -d= -f2-)"
  echo "reusing SIP_SOFTPHONE_PASSWORD from .env"
fi

# --- credential list --------------------------------------------------------
LIST_RESP="$(curl -sS -u "$AUTH" "$ROOT/SIP/CredentialLists.json")"
LIST_SID="$(printf '%s' "$LIST_RESP" | find_sid_by_friendly_name credential_lists "$LIST_NAME")"

if [ -z "$LIST_SID" ]; then
  CREATE_LIST_RESP="$(curl -sS -u "$AUTH" -X POST "$ROOT/SIP/CredentialLists.json" \
    --data-urlencode "FriendlyName=$LIST_NAME")"
  LIST_SID="$(require_sid "creating credential list" "$CREATE_LIST_RESP")"
  echo "created credential list $LIST_SID"
else
  echo "reusing credential list $LIST_SID"
fi

# --- credential -------------------------------------------------------------
CREDS_RESP="$(curl -sS -u "$AUTH" "$ROOT/SIP/CredentialLists/$LIST_SID/Credentials.json")"
CRED_SID="$(printf '%s' "$CREDS_RESP" | find_cred_sid_by_username "$USER_NAME")"

if [ -z "$CRED_SID" ]; then
  CREATE_CRED_RESP="$(curl -sS -u "$AUTH" -X POST "$ROOT/SIP/CredentialLists/$LIST_SID/Credentials.json" \
    --data-urlencode "Username=$USER_NAME" --data-urlencode "Password=$PW")"
  CRED_SID="$(require_sid "creating credential" "$CREATE_CRED_RESP")"
  echo "created credential $USER_NAME ($CRED_SID)"
else
  echo "reusing credential $USER_NAME ($CRED_SID)"
fi

# --- SIP domain -------------------------------------------------------------
DOMAIN_SID="$(grep '^TWILIO_SIP_DOMAIN_SID=' .env 2>/dev/null | cut -d= -f2- || true)"
DOMAIN="$(grep '^TWILIO_SIP_DOMAIN=' .env 2>/dev/null | cut -d= -f2- || true)"

if [ -z "$DOMAIN_SID" ]; then
  DOMAIN="photonics-dispatchers-$(openssl rand -hex 3).sip.twilio.com"
  RESP="$(curl -sS -u "$AUTH" -X POST "$ROOT/SIP/Domains.json" \
    --data-urlencode "DomainName=$DOMAIN" \
    --data-urlencode "FriendlyName=photonics-dispatchers" \
    --data-urlencode "VoiceUrl=$PUBLIC_BASE_URL/v1/webhooks/twilio/voice" \
    --data-urlencode "VoiceMethod=POST")"
  DOMAIN_SID="$(require_sid "creating SIP domain" "$RESP")"
  printf 'TWILIO_SIP_DOMAIN=%s\nTWILIO_SIP_DOMAIN_SID=%s\n' "$DOMAIN" "$DOMAIN_SID" >> .env
  echo "created SIP domain $DOMAIN ($DOMAIN_SID)"
else
  echo "reusing SIP domain $DOMAIN ($DOMAIN_SID)"
fi

# --- voice authentication: let the softphone register ----------------------
# SIP registration is off by default on a domain; the softphone cannot even
# attempt a REGISTER until it is enabled.
REG_RESP="$(curl -sS -u "$AUTH" -X POST "$ROOT/SIP/Domains/$DOMAIN_SID.json" \
  --data-urlencode "SipRegistration=true")"
printf 'sip_registration: %s\n' "$(printf '%s' "$REG_RESP" | json_field sip_registration)"

MAP_RESP="$(curl -sS -u "$AUTH" -X POST "$ROOT/SIP/Domains/$DOMAIN_SID/Auth/Calls/CredentialListMappings.json" \
  --data-urlencode "CredentialListSid=$LIST_SID")"
MAP_SID="$(printf '%s' "$MAP_RESP" | json_field sid)"
MAP_MSG="$(printf '%s' "$MAP_RESP" | json_field message)"
printf 'voice auth mapping: %s\n' "${MAP_SID:-$MAP_MSG}"

echo "---"
echo "SIP domain:      $DOMAIN"
echo "Softphone user:  $USER_NAME"
echo "Password:        stored in .env as SIP_SOFTPHONE_PASSWORD (not printed)"
echo "Voice URL:       $PUBLIC_BASE_URL/v1/webhooks/twilio/voice"
