#!/bin/sh
# Creates deploy/.env from deploy/.env.example with freshly generated secrets.
# On an existing deploy/.env, sets the secrets that are missing or empty, such
# as those an upgrade introduces, and changes nothing else: other new settings
# have defaults in the Compose file. The self-signed demo signing key of
# earlier versions gives way to a key that a demo certificate authority
# certifies; a demo signing key emptied alone gives way to a new one, and the
# certificate it replaces joins the previous signing certificates.
set -eu
umask 077

DEPLOY_DIR=$(cd "$(dirname "$0")/.." && pwd)
ENV_FILE="$DEPLOY_DIR/.env"
EXAMPLE="$DEPLOY_DIR/.env.example"

SECRETS="ONLYOFFICE_JWT_SECRET OIDC_CLIENT_SECRET OPENTDF_DB_PASSWORD OPENTDF_PLATFORM_DB_PASSWORD DIRECTORY_DB_PASSWORD DIRECTORY_READER_PASSWORD JOURNAL_DB_PASSWORD OPENTDF_PROVISIONER_CLIENT_SECRET DIRECTORY_ADMINISTRATION_SECRET OPENTDF_KAS_ROOT_KEY BINDING_SIGNATURE_SECRET"
# The settings of the demo key that signs document label bindings and of its
# certificate, set together; with those of the demo authority that issues the
# certificate, when deploy/.env has none.
SIGNER_SETTINGS="BINDING_SIGNING_KEY BINDING_SIGNING_CERTIFICATE"
AUTHORITY_SETTINGS="BINDING_TRUST_ANCHORS BINDING_AUTHORITY_KEY"

# Where the keys and certificates are generated.
KEY_DIR=$(mktemp -d)
trap 'rm -rf "$KEY_DIR" "$ENV_FILE.new"' EXIT
cat > "$KEY_DIR/extensions.cnf" << 'EXTENSIONS'
[ authority ]
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
[ signer ]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
EXTENSIONS

# OpenSSL reports on each certificate it signs: shown only when it fails.
quietly() {
  if ! output=$("$@" 2>&1); then
    printf '%s\n' "$output" >&2
    return 1
  fi
}

# Whether deploy/.env gives a setting a value.
is_set() {
  grep -q "^$1=." "$ENV_FILE"
}

# A value that deploy/.env sets.
value_of() {
  sed -n "s/^$1=//p" "$ENV_FILE" | head -n 1
}

# A key or certificates that deploy/.env sets in base64, decoded.
decoded() {
  value_of "$1" | openssl base64 -d -A
}

# The certificate of the demo authority whose key deploy/.env holds: the
# first of its trust anchors.
demo_authority_certificate() {
  decoded BINDING_TRUST_ANCHORS | openssl x509
}

# A generated key or certificate, base64-encoded to fit on one line.
encoded() {
  openssl base64 -A < "$KEY_DIR/$1"
}

# A new demo signing key, ECDSA P-256 as ADatP-4778.2 requires, and its
# certificate, which the demo authority issues: deploy/.env's, whose
# certificate is the first trust anchor, else a new one. Generated before
# deploy/.env is written, so that a failure leaves it unchanged.
new_signer() {
  if [ -e "$ENV_FILE" ] && is_set BINDING_AUTHORITY_KEY; then
    decoded BINDING_AUTHORITY_KEY > "$KEY_DIR/authority.key"
    demo_authority_certificate > "$KEY_DIR/authority.pem"
  else
    openssl ecparam -name prime256v1 -genkey -noout -out "$KEY_DIR/authority.key"
    openssl req -new -key "$KEY_DIR/authority.key" -subj "/CN=DCS ONLYOFFICE demo signing authority" -out "$KEY_DIR/authority.csr"
    quietly openssl x509 -req -in "$KEY_DIR/authority.csr" -signkey "$KEY_DIR/authority.key" -days 3650 -sha256 \
      -extfile "$KEY_DIR/extensions.cnf" -extensions authority -out "$KEY_DIR/authority.pem"
  fi
  openssl ecparam -name prime256v1 -genkey -noout -out "$KEY_DIR/key.pem"
  openssl req -new -key "$KEY_DIR/key.pem" -subj "/CN=DCS ONLYOFFICE demo binding signer" -out "$KEY_DIR/signer.csr"
  quietly openssl x509 -req -in "$KEY_DIR/signer.csr" -CA "$KEY_DIR/authority.pem" -CAkey "$KEY_DIR/authority.key" \
    -set_serial "0x$(openssl rand -hex 16)" -days 3650 -sha256 -extfile "$KEY_DIR/extensions.cnf" -extensions signer \
    -out "$KEY_DIR/certificate.pem"
}

# A line of .env.example, with a fresh value when it is an empty secret.
with_secret() {
  case "$1" in
    OPENTDF_DB_PASSWORD=)
      printf '%s%s\n' "$1" "$(openssl rand -hex 24)" ;;
    ONLYOFFICE_JWT_SECRET= | OIDC_CLIENT_SECRET= | OPENTDF_PLATFORM_DB_PASSWORD= | DIRECTORY_DB_PASSWORD= | \
      DIRECTORY_READER_PASSWORD= | JOURNAL_DB_PASSWORD= | OPENTDF_PROVISIONER_CLIENT_SECRET= | DIRECTORY_ADMINISTRATION_SECRET= | \
      OPENTDF_KAS_ROOT_KEY= | BINDING_SIGNATURE_SECRET=)
      printf '%s%s\n' "$1" "$(openssl rand -hex 32)" ;;
    BINDING_SIGNING_KEY=)
      printf '%s%s\n' "$1" "$(encoded key.pem)" ;;
    BINDING_SIGNING_CERTIFICATE=)
      printf '%s%s\n' "$1" "$(encoded certificate.pem)" ;;
    BINDING_TRUST_ANCHORS=)
      printf '%s%s\n' "$1" "$(encoded authority.pem)" ;;
    BINDING_AUTHORITY_KEY=)
      printf '%s%s\n' "$1" "$(encoded authority.key)" ;;
    *)
      printf '%s\n' "$1" ;;
  esac
}

# Without OpenSSL, the secrets would be left empty.
require_openssl() {
  if ! command -v openssl > /dev/null 2>&1; then
    echo "OpenSSL generates the secrets of $ENV_FILE: install it, then run this command again" >&2
    exit 1
  fi
}

if [ ! -e "$ENV_FILE" ]; then
  require_openssl
  new_signer
  while IFS= read -r line || [ -n "$line" ]; do
    with_secret "$line"
  done < "$EXAMPLE" > "$ENV_FILE"
  echo "created $ENV_FILE"
  exit 0
fi

key_set=false
certificate_set=false
is_set BINDING_SIGNING_KEY && key_set=true
is_set BINDING_SIGNING_CERTIFICATE && certificate_set=true
# A certificate generated now would not match the key.
if [ "$key_set" = true ] && [ "$certificate_set" = false ]; then
  echo "$ENV_FILE sets BINDING_SIGNING_KEY without its certificate, BINDING_SIGNING_CERTIFICATE: set it, or empty both for a new demo pair" >&2
  exit 1
fi
anchors_set=false
is_set BINDING_TRUST_ANCHORS && anchors_set=true
if is_set BINDING_AUTHORITY_KEY && [ "$anchors_set" = false ]; then
  echo "$ENV_FILE sets BINDING_AUTHORITY_KEY without its certificate, the first of BINDING_TRUST_ANCHORS: set it, or empty both" >&2
  exit 1
fi
if [ "$key_set" = false ] && [ "$anchors_set" = true ] && ! is_set BINDING_AUTHORITY_KEY; then
  echo "$ENV_FILE trusts the authorities of BINDING_TRUST_ANCHORS, whose keys it does not hold: set BINDING_SIGNING_KEY and BINDING_SIGNING_CERTIFICATE to a key and a certificate that one of them issued" >&2
  exit 1
fi

# Whether the demo authority issued the signing certificate, whatever its
# validity, as the policy service checks the previous signing certificates.
# LibreSSL does not know -no_check_time: there, a certificate past its
# validity counts as one that the demo authority did not issue.
demo_authority_issued_signing_certificate() {
  is_set BINDING_AUTHORITY_KEY || return 1
  demo_authority_certificate > "$KEY_DIR/authority.pem"
  decoded BINDING_SIGNING_CERTIFICATE > "$KEY_DIR/signing.pem"
  openssl verify -no_check_time -CAfile "$KEY_DIR/authority.pem" "$KEY_DIR/signing.pem" > /dev/null 2>&1 ||
    openssl verify -CAfile "$KEY_DIR/authority.pem" "$KEY_DIR/signing.pem" > /dev/null 2>&1
}

# A signing certificate whose key was emptied gives way to a new demo pair
# when the demo authority issued it: a deployment that signs with a key its
# own PKI certifies sets both settings itself.
if [ "$key_set" = false ] && [ "$certificate_set" = true ]; then
  require_openssl
  if ! demo_authority_issued_signing_certificate; then
    echo "$ENV_FILE sets BINDING_SIGNING_CERTIFICATE without its key, BINDING_SIGNING_KEY, and holds no demo authority that issued it: set the key, or empty both for a new demo pair" >&2
    exit 1
  fi
fi

# Whether deploy/.env signs with the self-signed demo certificate that this
# script generated before demo authorities existed.
signs_with_self_signed_demo_certificate() {
  decoded BINDING_SIGNING_CERTIFICATE > "$KEY_DIR/earlier.pem"
  subject=$(openssl x509 -in "$KEY_DIR/earlier.pem" -noout -subject)
  issuer=$(openssl x509 -in "$KEY_DIR/earlier.pem" -noout -issuer)
  [ "${subject#subject=}" = "${issuer#issuer=}" ] && [ "${subject#*DCS ONLYOFFICE demo binding signer}" != "$subject" ]
}

missing=""
for name in $SECRETS; do
  if ! is_set "$name"; then
    missing="$missing $name"
  fi
done
# What becomes of the demo signing key: kept; new, when neither it nor its
# certificate is set, with the demo authority when there is none yet;
# renewed, when the key alone was emptied, its certificate joining the
# previous signing certificates, which still check the portion label
# bindings it signed; or upgraded, when the self-signed demo key of earlier
# versions gives way to a key that a new demo authority certifies, its
# certificate not kept: no authority issued it.
signer=kept
if [ "$key_set" = false ] && [ "$certificate_set" = true ]; then
  signer=renewed
  missing="$missing BINDING_SIGNING_KEY"
elif [ "$key_set" = false ]; then
  signer=new
  missing="$missing $SIGNER_SETTINGS"
  [ "$anchors_set" = true ] || missing="$missing $AUTHORITY_SETTINGS"
elif [ "$anchors_set" = false ] && signs_with_self_signed_demo_certificate; then
  signer=upgraded
  missing="$missing $AUTHORITY_SETTINGS"
fi

# A line of deploy/.env, with a fresh value when it is a missing secret or
# a setting of the demo signing key that changes, and the previous signing
# certificates with the one that a renewed key replaces.
filled() {
  case "$signer:$1" in
    renewed:BINDING_SIGNING_CERTIFICATE=* | upgraded:BINDING_SIGNING_KEY=* | upgraded:BINDING_SIGNING_CERTIFICATE=*)
      with_secret "${1%%=*}="
      return ;;
    renewed:BINDING_PREVIOUS_CERTIFICATES=*)
      printf 'BINDING_PREVIOUS_CERTIFICATES=%s\n' "$(encoded previous.pem)"
      return ;;
  esac
  case "$1" in
    *=)
      case " $missing " in
        *" ${1%=} "*)
          with_secret "$1"
          return ;;
      esac ;;
  esac
  printf '%s\n' "$1"
}

if [ -n "$missing" ]; then
  require_openssl
  if [ "$signer" != kept ]; then
    new_signer
  fi
  # The previous signing certificates, then the one the renewed key replaces.
  if [ "$signer" = renewed ]; then
    {
      decoded BINDING_PREVIOUS_CERTIFICATES
      decoded BINDING_SIGNING_CERTIFICATE
    } > "$KEY_DIR/previous.pem"
  fi
  {
    while IFS= read -r line || [ -n "$line" ]; do
      filled "$line"
    done < "$ENV_FILE"
    # Secrets without even an empty line.
    for name in $missing; do
      grep -q "^$name=" "$ENV_FILE" || with_secret "$name="
    done
    # A deploy/.env written before previous signing certificates existed has
    # no line for them.
    if [ "$signer" = renewed ] && ! grep -q "^BINDING_PREVIOUS_CERTIFICATES=" "$ENV_FILE"; then
      printf 'BINDING_PREVIOUS_CERTIFICATES=%s\n' "$(encoded previous.pem)"
    fi
  } > "$ENV_FILE.new"
  mv "$ENV_FILE.new" "$ENV_FILE"
fi
count=0
for name in $missing; do
  echo "set $name"
  count=$((count + 1))
done
echo "$ENV_FILE had $count missing secret(s)"
case "$signer" in
  renewed)
    echo "replaced BINDING_SIGNING_CERTIFICATE, whose key was emptied, with the new key's, and added it to BINDING_PREVIOUS_CERTIFICATES: restart the policy service, and the portions sealed before still open without a warning" ;;
  upgraded)
    echo "replaced BINDING_SIGNING_KEY and BINDING_SIGNING_CERTIFICATE, the demo's self-signed pair, with a key that the new demo authority certifies: files signed with the previous key are logged until their next save" ;;
  kept)
    if [ "$anchors_set" = false ]; then
      echo "BINDING_TRUST_ANCHORS is empty: the policy service trusts its signing certificate alone, and would log the files signed with it after a change of key. To have a demo authority certify the key instead, empty BINDING_SIGNING_KEY and BINDING_SIGNING_CERTIFICATE, then run this command again"
    fi ;;
esac
