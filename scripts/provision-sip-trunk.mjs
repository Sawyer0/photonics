#!/usr/bin/env node
/**
 * Provisions the Twilio Elastic SIP Trunk used for dispatcher desk phones and
 * softphones (termination from the dispatcher, origination to the dispatcher).
 *
 * Required environment:
 *   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN
 *   SIP_ORIGINATION_URI   e.g. sip:pbx.example.com or sip:203.0.113.10:5061
 *   TWILIO_PHONE_NUMBER   the existing number to associate with the trunk
 *
 * Optional environment:
 *   TWILIO_SIP_TRUNK_SID  reuse an existing trunk instead of creating one
 *   SIP_TRUNK_FRIENDLY_NAME (default "photonics-dispatchers")
 *   SIP_TRUNK_DOMAIN_NAME   (default "<friendly-name>.pstn.twilio.com")
 *   PUBLIC_BASE_URL         used to build the disaster recovery URL
 *   SIP_DISASTER_RECOVERY_URL (default "<PUBLIC_BASE_URL>/twiml/terminal/unknown")
 *
 * The script is idempotent: an existing origination URI or number association is
 * left untouched. Run it with the same credentials as the server.
 */
const API_ROOT = "https://api.twilio.com";
const API_VERSION = "2010-04-01";

function required(name) {
  const value = process.env[name];
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value.trim();
}

function optional(name, fallback) {
  const value = process.env[name];
  return value === undefined || value.trim().length === 0 ? fallback : value.trim();
}

function buildAuth() {
  const accountSid = required("TWILIO_ACCOUNT_SID");
  const authToken = required("TWILIO_AUTH_TOKEN");
  const encoded = Buffer.from(`${accountSid}:${authToken}`).toString("base64");
  return { accountSid, authorization: `Basic ${encoded}` };
}

async function twilioRequest({ authorization }, method, path, form) {
  const body = form === undefined ? undefined : new URLSearchParams(form).toString();
  const response = await fetch(`${API_ROOT}${path}`, {
    method,
    headers: {
      Authorization: authorization,
      ...(body === undefined
        ? {}
        : { "Content-Type": "application/x-www-form-urlencoded" }),
    },
    ...(body === undefined ? {} : { body }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Twilio ${method} ${path} failed (${response.status}): ${text}`);
  }
  return text.length === 0 ? {} : JSON.parse(text);
}

function normalizeOriginationUri(raw) {
  const trimmed = raw.trim();
  const withScheme = trimmed.startsWith("sip:") ? trimmed : `sip:${trimmed}`;
  // Twilio does not support sips:; TLS is expressed as a transport parameter.
  const withoutSips = withScheme.replace(/^sips:/i, "sip:");
  return withoutSips.includes("transport=")
    ? withoutSips
    : `${withoutSips};transport=tls`;
}

async function ensureTrunk(auth) {
  const existingSid = optional("TWILIO_SIP_TRUNK_SID", "");
  if (existingSid.length > 0) {
    return { sid: existingSid, created: false };
  }
  const friendlyName = optional("SIP_TRUNK_FRIENDLY_NAME", "photonics-dispatchers");
  const domainName = optional(
    "SIP_TRUNK_DOMAIN_NAME",
    `${friendlyName}.pstn.twilio.com`,
  );
  const publicBaseUrl = optional("PUBLIC_BASE_URL", "http://localhost:3001");
  const disasterRecoveryUrl = optional(
    "SIP_DISASTER_RECOVERY_URL",
    `${publicBaseUrl}/twiml/terminal/unknown`,
  );
  const trunk = await twilioRequest(
    auth,
    "POST",
    `/v1/Trunks`,
    {
      FriendlyName: friendlyName,
      DomainName: domainName,
      DisasterRecoveryUrl: disasterRecoveryUrl,
      Secure: "false",
    },
  );
  if (typeof trunk.sid !== "string") {
    throw new Error("Twilio did not return a trunk SID");
  }
  return { sid: trunk.sid, created: true };
}

async function ensureOriginationUri(auth, trunkSid) {
  const sipUrl = normalizeOriginationUri(required("SIP_ORIGINATION_URI"));
  const existing = await twilioRequest(
    auth,
    "GET",
    `/v1/Trunks/${trunkSid}/OriginationUrls`,
  );
  const alreadyThere = Array.isArray(existing.origination_urls)
    ? existing.origination_urls.some((entry) => entry.sip_url === sipUrl)
    : false;
  if (alreadyThere) {
    return { sipUrl, created: false };
  }
  await twilioRequest(
    auth,
    "POST",
    `/v1/Trunks/${trunkSid}/OriginationUrls`,
    {
      SipUrl: sipUrl,
      FriendlyName: optional("SIP_ORIGINATION_FRIENDLY_NAME", "dispatcher-pbx"),
      Priority: "1",
      Weight: "1",
      Enabled: "true",
    },
  );
  return { sipUrl, created: true };
}

async function ensureNumberAssociation(auth, trunkSid) {
  const phoneNumber = required("TWILIO_PHONE_NUMBER");
  const { accountSid } = auth;
  const incoming = await twilioRequest(
    auth,
    "GET",
    `/${API_VERSION}/Accounts/${accountSid}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(phoneNumber)}`,
  );
  const number = Array.isArray(incoming.incoming_phone_numbers)
    ? incoming.incoming_phone_numbers[0]
    : undefined;
  if (number === undefined || typeof number.sid !== "string") {
    throw new Error(`No IncomingPhoneNumber found for ${phoneNumber}`);
  }
  const associated = await twilioRequest(
    auth,
    "GET",
    `/v1/Trunks/${trunkSid}/PhoneNumbers`,
  );
  const alreadyAssociated = Array.isArray(associated.phone_numbers)
    ? associated.phone_numbers.some((entry) => entry.phone_number_sid === number.sid)
    : false;
  if (alreadyAssociated) {
    return { phoneNumber, created: false };
  }
  await twilioRequest(
    auth,
    "POST",
    `/v1/Trunks/${trunkSid}/PhoneNumbers`,
    { PhoneNumberSid: number.sid },
  );
  return { phoneNumber, created: true };
}

async function main() {
  const auth = buildAuth();
  const trunk = await ensureTrunk(auth);
  const origination = await ensureOriginationUri(auth, trunk.sid);
  const number = await ensureNumberAssociation(auth, trunk.sid);
  console.log(
    JSON.stringify(
      {
        trunk_sid: trunk.sid,
        trunk_created: trunk.created,
        origination_uri: origination.sipUrl,
        origination_created: origination.created,
        phone_number: number.phoneNumber,
        number_associated: number.created,
      },
      null,
      2,
    ),
  );
  console.log(
    "Confirm inbound calls still reach /v1/webhooks/twilio/voice in the Twilio Console.",
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
